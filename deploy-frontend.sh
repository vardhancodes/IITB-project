#!/usr/bin/env bash
# Usage: ./deploy-frontend.sh [stack-name]
set -euo pipefail
STACK=${1:-campus-lost-found}
out() { aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }

cat > frontend/config.js <<CFG
window.APP_CONFIG = {
  region: "$(out Region)",
  apiUrl: "$(out ApiUrl)",
  clientId: "$(out UserPoolClientId)",
  allowedDomain: "$(out AllowedDomain)"
};
CFG

aws s3 sync frontend "s3://$(out SiteBucketName)" --delete
echo "Done. Open: $(out SiteUrl)"
