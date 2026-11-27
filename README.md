# Campus Lost & Found (AWS serverless)

Students sign in with their college email, post LOST / FOUND items with a photo,
get AI auto-tags (Rekognition), search the board, and receive an email when a
likely match is posted. Emails are never shown publicly; replies are relayed.

## Services
S3 + CloudFront (site) · Cognito (auth) · API Gateway HTTP API · Lambda (Python 3.12)
· DynamoDB (+Streams) · S3 (photos) · Rekognition · SES — all defined in `template.yaml`.

## Deploy
Prerequisites: AWS account, AWS CLI (`aws configure`), AWS SAM CLI, Python 3.12.

1. **Verify a sender in SES** (Console -> SES -> Verified identities -> your email).
   New SES accounts are in *sandbox*: you can only email verified addresses.
   For the demo, verify your teammates' emails too, or request production access.
2. Deploy the backend:
   ```bash
   sam build
   sam deploy --guided   # stack name: campus-lost-found
   # SenderEmail = your verified SES email
   # AllowedEmailDomain = college.edu (or empty for any email)
   ```
3. Upload the website (writes `frontend/config.js` from stack outputs):
   ```bash
   ./deploy-frontend.sh campus-lost-found
   ```
4. Open the `SiteUrl` printed at the end. Sign up -> enter the emailed code -> post.

## Layout
```
template.yaml          infrastructure (SAM / CloudFormation)
backend/app.py         REST API (items, upload URL, claim, contact)
backend/match.py       DynamoDB Stream trigger: match LOST vs FOUND, email owner
backend/presignup.py   Cognito trigger: restrict to college email domain
frontend/              static site (HTML/CSS/JS, no build step)
```

## API (JWT from Cognito in `Authorization` header)
| Method | Path | Purpose |
|---|---|---|
| POST | /upload-url | presigned S3 PUT URL for a photo |
| POST | /items | create LOST/FOUND post (Rekognition tags the photo) |
| GET | /items?type=&q= | browse/search open posts |
| GET | /my-items | your posts |
| PATCH | /items/{id}/claim | poster marks item returned |
| POST | /items/{id}/contact | relay a message to the poster via SES |

## Clean up
`aws s3 rm s3://<SiteBucketName> --recursive` and empty the images bucket, then
`sam delete --stack-name campus-lost-found`.

## Known limits / next steps
DynamoDB `Scan` is fine for one campus; add a GSI or OpenSearch if it grows.
Tighten CORS origins to your CloudFront domain. Add a custom domain with Route 53 + ACM.
