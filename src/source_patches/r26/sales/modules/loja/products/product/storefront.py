"""Regras de exibição da vitrine, sem alterar os dados persistidos."""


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
