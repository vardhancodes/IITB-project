import json
import os
import re
import time
import uuid
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Attr

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE"])
S3 = boto3.client("s3")
REK = boto3.client("rekognition")
SES = boto3.client("ses")
BUCKET = os.environ["BUCKET"]
SENDER = os.environ.get("SENDER_EMAIL", "")

PUBLIC_FIELDS = ("itemId", "type", "title", "description", "location",
                 "category", "labels", "status", "createdAt")
KEY_RE = re.compile(r"^items/[0-9a-f-]{36}\.jpg$")


class Enc(json.JSONEncoder):
    def default(self, o):
        if isinstance(o, Decimal):
            return int(o) if o % 1 == 0 else float(o)
        return super().default(o)


def resp(code, body):
    return {"statusCode": code,
            "headers": {"Content-Type": "application/json"},
            "body": json.dumps(body, cls=Enc)}


def me(event):
    claims = event["requestContext"]["authorizer"]["jwt"]["claims"]
    return claims["email"].lower()


def public(item, viewer):
    """Strip private fields (owner email, secret detail) before returning."""
    out = {k: item.get(k) for k in PUBLIC_FIELDS}
    out["mine"] = item.get("ownerEmail") == viewer
    if item.get("imageKey"):
        out["imageUrl"] = S3.generate_presigned_url(
            "get_object", Params={"Bucket": BUCKET, "Key": item["imageKey"]},
            ExpiresIn=3600)
    return out


def scan(filter_expr):
    kw = {"FilterExpression": filter_expr}
    items = []
    while True:
        r = TABLE.scan(**kw)
        items += r["Items"]
        if "LastEvaluatedKey" not in r:
            return items
        kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]


def upload_url(event):
    key = f"items/{uuid.uuid4()}.jpg"
    url = S3.generate_presigned_url(
        "put_object",
        Params={"Bucket": BUCKET, "Key": key, "ContentType": "image/jpeg"},
        ExpiresIn=300)
    return resp(200, {"uploadUrl": url, "imageKey": key})


def create_item(event):
    b = json.loads(event.get("body") or "{}")
    if b.get("type") not in ("LOST", "FOUND"):
        return resp(400, {"error": "type must be LOST or FOUND"})
    title = (b.get("title") or "").strip()
    if not 2 <= len(title) <= 80:
        return resp(400, {"error": "Title must be 2-80 characters"})

    image_key = b.get("imageKey") or ""
    labels = []
    if image_key:
        if not KEY_RE.match(image_key):
            return resp(400, {"error": "Invalid image"})
        try:  # Rekognition auto-tags the photo; failure should not block posting
            r = REK.detect_labels(
                Image={"S3Object": {"Bucket": BUCKET, "Name": image_key}},
                MaxLabels=8, MinConfidence=80)
            labels = [l["Name"].lower() for l in r["Labels"]]
        except Exception as e:
            print("rekognition failed:", e)

    item = {
        "itemId": str(uuid.uuid4()),
        "type": b["type"],
        "title": title,
        "description": (b.get("description") or "").strip()[:500],
        "location": (b.get("location") or "").strip()[:100],
        "category": (b.get("category") or "Other")[:30],
        "secretDetail": (b.get("secretDetail") or "").strip()[:200],
        "imageKey": image_key,
        "labels": labels,
        "ownerEmail": me(event),
        "status": "OPEN",
        "createdAt": int(time.time()),
    }
    TABLE.put_item(Item=item)
    return resp(201, public(item, item["ownerEmail"]))


def list_items(event):
    params = event.get("queryStringParameters") or {}
    viewer = me(event)
    flt = Attr("status").eq("OPEN")
    if params.get("type") in ("LOST", "FOUND"):
        flt = flt & Attr("type").eq(params["type"])
    words = (params.get("q") or "").lower().split()
    items = []
    for i in scan(flt):
        hay = " ".join([i["title"], i.get("description", ""), i.get("location", ""),
                        i.get("category", ""), " ".join(i.get("labels", []))]).lower()
        if all(w in hay for w in words):
            items.append(i)
    items.sort(key=lambda i: -i["createdAt"])
    return resp(200, [public(i, viewer) for i in items[:60]])


def my_items(event):
    viewer = me(event)
    items = sorted(scan(Attr("ownerEmail").eq(viewer)), key=lambda i: -i["createdAt"])
    return resp(200, [public(i, viewer) for i in items])


def claim_item(event):
    item = TABLE.get_item(Key={"itemId": event["pathParameters"]["id"]}).get("Item")
    if not item:
        return resp(404, {"error": "Item not found"})
    if item["ownerEmail"] != me(event):
        return resp(403, {"error": "Only the poster can close this post"})
    TABLE.update_item(Key={"itemId": item["itemId"]},
                      UpdateExpression="SET #s = :c",
                      ExpressionAttributeNames={"#s": "status"},
                      ExpressionAttributeValues={":c": "CLAIMED"})
    return resp(200, {"ok": True})


def contact_owner(event):
    """Relay a message to the poster so emails are never shown publicly."""
    viewer = me(event)
    item = TABLE.get_item(Key={"itemId": event["pathParameters"]["id"]}).get("Item")
    if not item or item["status"] != "OPEN":
        return resp(404, {"error": "Item not available"})
    if item["ownerEmail"] == viewer:
        return resp(400, {"error": "This is your own post"})
    msg = (json.loads(event.get("body") or "{}").get("message") or "").strip()[:500]
    if len(msg) < 5:
        return resp(400, {"error": "Please write a short message"})

    verify = ""
    if item["type"] == "FOUND" and item.get("secretDetail"):
        verify = (f"\n\nTip: you hid this detail when posting - ask them to describe it "
                  f"before handing the item over: \"{item['secretDetail']}\"")
    body = (f"Someone replied to your {item['type']} post \"{item['title']}\":\n\n"
            f"{msg}\n\nReply directly to this email to reach them ({viewer}).{verify}")
    try:
        SES.send_email(
            Source=SENDER,
            Destination={"ToAddresses": [item["ownerEmail"]]},
            ReplyToAddresses=[viewer],
            Message={"Subject": {"Data": f"Campus Lost & Found: reply about \"{item['title']}\""},
                     "Body": {"Text": {"Data": body}}})
    except Exception as e:
        print("ses failed:", e)
        return resp(502, {"error": "Could not send email right now"})
    return resp(200, {"ok": True})


ROUTES = {
    "POST /upload-url": upload_url,
    "POST /items": create_item,
    "GET /items": list_items,
    "GET /my-items": my_items,
    "PATCH /items/{id}/claim": claim_item,
    "POST /items/{id}/contact": contact_owner,
}


def handler(event, context):
    fn = ROUTES.get(event["routeKey"])
    if not fn:
        return resp(404, {"error": "Not found"})
    try:
        return fn(event)
    except (ValueError, KeyError) as e:
        return resp(400, {"error": f"Bad request: {e}"})
    except Exception as e:
        print("error:", repr(e))
        return resp(500, {"error": "Something went wrong"})
