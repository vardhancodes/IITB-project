import os
import re

import boto3
from boto3.dynamodb.conditions import Attr
from boto3.dynamodb.types import TypeDeserializer

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE"])
SES = boto3.client("ses")
SENDER = os.environ.get("SENDER_EMAIL", "")
SITE = os.environ.get("SITE_URL", "")
DESER = TypeDeserializer()
STOP = {"the", "and", "with", "for", "lost", "found", "has", "have", "near", "from", "that", "this"}
THRESHOLD = 3


def words(text):
    return {w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) > 2 and w not in STOP}


def score(a, b):
    s = 0
    if a.get("category") and a.get("category") == b.get("category") and a["category"] != "Other":
        s += 1
    s += len(set(a.get("labels", [])) & set(b.get("labels", [])))
    s += len(words(a["title"]) & words(b["title"]))
    s += len(words(a.get("description")) & words(b.get("description"))) // 2
    if a.get("location") and a["location"].lower() == b.get("location", "").lower():
        s += 1
    return s


def notify(lost, found):
    body = (f"A FOUND post may match your lost item \"{lost['title']}\":\n\n"
            f"  {found['title']}\n  Location: {found.get('location') or 'not given'}\n"
            f"  {found.get('description', '')}\n\n"
            f"Open Campus Lost & Found to check it and contact the finder: {SITE}")
    try:
        SES.send_email(Source=SENDER,
                       Destination={"ToAddresses": [lost["ownerEmail"]]},
                       Message={"Subject": {"Data": "Possible match for your lost item"},
                                "Body": {"Text": {"Data": body}}})
    except Exception as e:
        print("ses failed:", e)


def handler(event, context):
    for rec in event["Records"]:
        new = {k: DESER.deserialize(v) for k, v in rec["dynamodb"]["NewImage"].items()}
        other_type = "FOUND" if new["type"] == "LOST" else "LOST"
        others = TABLE.scan(FilterExpression=Attr("type").eq(other_type) & Attr("status").eq("OPEN"))["Items"]
        for o in others:
            lost, found = (new, o) if new["type"] == "LOST" else (o, new)
            if lost["ownerEmail"] != found["ownerEmail"] and score(lost, found) >= THRESHOLD:
                notify(lost, found)
