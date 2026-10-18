"""Regras de autorização e estado para a entrega manual."""


def has_manual_items(cart: dict, products: dict) -> bool:
    for item in cart.get("items") or []:
        product = products.get(item.get("product_id")) or {}
        if (product.get("info") or {}).get("delivery_type") == "manual":
            return True
    return False


def payment_ready_for_manual_delivery(cart: dict) -> bool:
    # A aprovação do gateway passa por _handle_payment_approved; apenas status
    # "approved" pode ser gravado antes da finalização do pedido.
    return bool(cart.get("approval_processed_at")) and cart.get("status") == "approved"


def member_has_delivery_role(member, role_id) -> bool:
    if not role_id:
        return False
    try:
        expected = int(role_id)
    except (TypeError, ValueError):
        return False
    return any(getattr(role, "id", None) == expected for role in (getattr(member, "roles", None) or []))
