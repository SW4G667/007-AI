"""Regras de exibição da vitrine, sem alterar os dados persistidos."""

import re


_CUSTOM_EMOJI = re.compile(r"<a?:[A-Za-z0-9_]{2,32}:[0-9]{17,22}>")
PUBLIC_LAYOUT_MODE = "valtrex_storefront_r28"


def automatic_delivery_emoji(emoji_values: dict | None) -> str:
    """Prefere os assets verdes do próprio bot; um ID antigo nunca quebra o card."""
    values = emoji_values if isinstance(emoji_values, dict) else {}
    for key in ("raioverde", "autverde", "checkverde", "green"):
        value = str(values.get(key) or "").strip()
        if _CUSTOM_EMOJI.fullmatch(value):
            return value
    return "🟢"


def options_hint(label: str) -> str:
    clean = str(label or "Ver opções").replace("\n", " ").replace('"', "").strip()
    return f'Clique no botão "{clean}" para ver as variações disponíveis.'


def button_label(configured: str | None, option_count: int, customized: bool = False) -> str:
    label = str(configured or "").strip()
    # "Comprar" era o padrão gravado pelos modelos antigos. O novo fluxo
    # sempre mostra as opções em resposta privada, inclusive se existir uma.
    if option_count and not customized and (not label or label.casefold() == "comprar"):
        return "Ver opções"
    return label or "Ver opções"


def is_automatic_delivery(delivery_type: str | None) -> bool:
    return str(delivery_type or "automatic").strip().casefold() in {
        "automatic", "automatico", "automático", "auto"
    }


def is_current_public_layout(mode: str | None) -> bool:
    return str(mode or "").strip().casefold() == PUBLIC_LAYOUT_MODE
