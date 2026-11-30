from apps.notifications.models import Notification, NotificationCategory


def notify_user(
    *,
    recipient,
    title: str,
    message: str,
    category: str = NotificationCategory.SYSTEM,
    link: str = "",
) -> Notification:
    return Notification.objects.create(
        recipient=recipient,
        title=title[:150],
        message=message,
        category=category,
        link=link,
    )
