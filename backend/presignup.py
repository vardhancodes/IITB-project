import os


def handler(event, context):
    """Cognito Pre sign-up trigger: only allow the college email domain."""
    domain = os.environ.get("ALLOWED_DOMAIN", "").strip().lower().lstrip("@")
    email = event["request"]["userAttributes"].get("email", "").lower()
    if domain and not email.endswith("@" + domain):
        raise Exception(f"Please sign up with your @{domain} email address.")
    return event
