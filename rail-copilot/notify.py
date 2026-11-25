"""Notifications, sent only through channels the user configured themselves
(their own SMTP account) or a local desktop notification. No third-party
notification service, no data leaves the machine except to the user's own
mail server.
"""
import smtplib
from email.mime.text import MIMEText

import db


def send_email(subject: str, body: str) -> bool:
    settings = db.get_all_settings(decrypt_secrets=True)
    host = settings.get("smtp_host")
    port = settings.get("smtp_port")
    user = settings.get("smtp_user")
    password = settings.get("smtp_pass")
    to_addr = settings.get("notify_email_to") or user

    if not (host and port and user and password and to_addr):
        return False

    msg = MIMEText(body)
    msg["Subject"] = subject
    msg["From"] = user
    msg["To"] = to_addr

    try:
        with smtplib.SMTP(host, int(port), timeout=15) as server:
            server.starttls()
            server.login(user, password)
            server.sendmail(user, [to_addr], msg.as_string())
        return True
    except Exception as e:
        db.log_activity("notify_error", "Email notification failed", str(e))
        return False


def send_desktop(title: str, message: str) -> bool:
    try:
        from plyer import notification
        notification.notify(title=title, message=message, app_name="Rail Co-Pilot", timeout=20)
        return True
    except Exception:
        return False


def notify(title: str, message: str):
    """Fire every configured channel; always also record it so the dashboard
    can show it even if no channel is configured."""
    db.log_activity("alert", title, message)
    send_desktop(title, message)
    send_email(title, message)
