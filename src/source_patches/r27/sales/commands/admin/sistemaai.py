import re

import disnake
from disnake.ext import commands

from functions.ai_api import (
    DEFAULT_OPENAI_MODEL,
    DEFAULT_XAI_MODEL,
    chamar_ia_detalhada,
    get_ai_status,
    clear_ai_cooldowns,
)
from functions.database import database as db
from functions.emoji import emoji
from .panel_v2 import back_row, configured_label, status_label


def _safe_button_emoji(name: str, fallback: str | None = None):
    def is_safe(value: str | None) -> bool:
        if not isinstance(value, str):
            return False
        stripped = value.strip()
        return stripped.startswith("<:") or stripped.startswith("<a:")

    value = getattr(emoji, name, None)
    if is_safe(value):
        return value.strip()
    fallback_value = getattr(emoji, str(fallback or ""), None)
    if is_safe(fallback_value):
        return fallback_value.strip()
    return None


async def _safe_ephemeral(inter: disnake.Interaction, text: str) -> None:
    try:
        if not inter.response.is_done():
            await inter.response.send_message(text, ephemeral=True)
        else:
            await inter.followup.send(text, ephemeral=True)
    except Exception as exc:
        print(f"[SistemaIA] Falha ao responder interacao: {type(exc).__name__}")


def _masked_status(value) -> str:
    return configured_label(str(value or "").strip())


def _public_ai_error(diag: dict) -> str:
    """Explica a falha sem publicar texto bruto da API nem a credencial."""
    errors = " ".join(str(item) for item in (diag.get("errors") or []))[:1500].lower()
    if "manager" in errors and "desativad" in errors:
        return "A IA foi desativada pelo Manager. Peça ao responsável para reativá-la no painel do Manager."
    if "desativad" in errors:
        return "A IA está desativada. Ative em `/painel` > Sistema IA."
    if "nenhuma api key" in errors:
        return "Configure uma chave em `/painel` > Sistema IA > APIs."
    if "http 401" in errors or "http 403" in errors:
        return "A API recusou a credencial ou o acesso ao modelo (HTTP 401/403). Confira a chave e o modelo em Sistema IA."
    if "http 429" in errors and any(term in errors for term in ("insufficient_quota", "quota", "credits", "billing")):
        return "A API respondeu HTTP 429 por falta de créditos/cota. Confira o faturamento dessa conta ou configure outra chave/provedor com saldo em Sistema IA > APIs."
    if "http 429" in errors:
        return "A API atingiu o limite de requisições (HTTP 429). Aguarde e tente novamente."
    if "http 404" in errors or "http 400" in errors:
        return "O modelo ou formato da requisição foi recusado (HTTP 400/404). Confira o modelo em Sistema IA > APIs."
    if "timeout" in errors or "conexao" in errors:
        return "A API demorou para responder ou perdeu a conexão. Tente novamente em instantes."
    if "cooldown" in errors:
        return "As APIs estão em espera temporária após uma falha. Teste novamente em instantes."
    return "Nenhuma API retornou resposta. Use `/painel` > Sistema IA > Testar para verificar a configuração."


class SistemaIAPanel(commands.Cog):
    """Configuracao e uso da IA do bot."""

    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self._mention_inflight: set[int] = set()

    def display_sistemaai_panel(self, inter: disnake.MessageInteraction):
        ai_config = db.get_document("ai_config") or {}
        status = get_ai_status()
        prompt_ok = bool(str(ai_config.get("system_prompt") or "").strip())
        connections = (
            "### Conexões\n"
            f"OpenAI 1: {configured_label(status['openai_1'])}  ·  "
            f"OpenAI 2: {configured_label(status['openai_2'])}\n"
            f"xAI / Grok: {configured_label(status['xai'])}\n"
            f"-# Fallback: {'outra chave disponível' if status['provider_count'] > 1 else 'configure outra chave/provedor para ter alternativa'}"
        )
        behavior = (
            "### Respostas\n"
            f"-# Modelo OpenAI: `{status['openai_model']}` · Grok: `{status['xai_model']}`\n"
            f"-# Prompt: {'configurado' if prompt_ok else 'padrão'}"
        )
        container = disnake.ui.Container(
            disnake.ui.TextDisplay(
                f"## 🤖 Central de IA\n-# Painel › Automações › IA  ·  "
                f"{'🔒 Bloqueada pelo Manager' if status.get('manager_disabled') else ('🟢 Ativa' if status['enabled'] else '⚪ Desativada')}"
            ),
            disnake.ui.Separator(spacing=disnake.SeparatorSpacing.small),
            disnake.ui.TextDisplay(connections),
            disnake.ui.Separator(spacing=disnake.SeparatorSpacing.small),
            disnake.ui.TextDisplay(behavior),
            disnake.ui.TextDisplay(
                "-# Se a API responder HTTP 429 por falta de créditos, confira o faturamento "
                "ou use outra chave com saldo."
            ),
            disnake.ui.Separator(spacing=disnake.SeparatorSpacing.small),
            disnake.ui.ActionRow(
                disnake.ui.Button(label="Configurar APIs", style=disnake.ButtonStyle.blurple, emoji=_safe_button_emoji("key", "key"), custom_id="SistemaIA_ConfigAPI"),
                disnake.ui.Button(label="Editar prompt", style=disnake.ButtonStyle.grey, custom_id="SistemaIA_Prompt"),
                disnake.ui.Button(label="Testar resposta", style=disnake.ButtonStyle.grey, custom_id="SistemaIA_Testar"),
            ),
            disnake.ui.ActionRow(
                disnake.ui.Button(
                    label="Desativar" if status["enabled"] else "Ativar",
                    style=disnake.ButtonStyle.danger if status["enabled"] else disnake.ButtonStyle.success,
                    emoji=_safe_button_emoji("power", "power"), custom_id="SistemaIA_Toggle",
                ),
                disnake.ui.Button(label="Diagnóstico", style=disnake.ButtonStyle.grey, custom_id="SistemaIA_Config"),
            ),
        )
        return [container, back_row("PainelInicial")]

    async def _refresh_panel(self, inter: disnake.MessageInteraction):
        try:
            await inter.edit_original_message(
                content=None,
                embed=None,
                components=self.display_sistemaai_panel(inter),
                flags=disnake.MessageFlags(is_components_v2=True),
            )
        except Exception as exc:
            print(f"[SistemaIA] Falha ao atualizar painel: {type(exc).__name__}")

    @commands.Cog.listener("on_message_interaction")
    async def SistemaIA_Button_Listener(self, inter: disnake.MessageInteraction):
        custom_id = getattr(inter.component, "custom_id", "") or ""
        if not custom_id.startswith("SistemaIA"):
            return

        if custom_id == "SistemaIA_ConfigAPI":
            current = db.get_document("ai_config") or {}

            class ApiModal(disnake.ui.Modal):
                def __init__(self):
                    super().__init__(
                        title="Configurar APIs da IA",
                        custom_id="SistemaIA_ApiModal",
                        components=[
                            disnake.ui.TextInput(
                                label="OpenAI API Key 1",
                                custom_id="openai_api_key_1",
                                style=disnake.TextInputStyle.paragraph,
                                required=False,
                                max_length=512,
                                placeholder="Deixe vazio para manter; APAGAR para remover",
                            ),
                            disnake.ui.TextInput(
                                label="OpenAI API Key 2",
                                custom_id="openai_api_key_2",
                                style=disnake.TextInputStyle.paragraph,
                                required=False,
                                max_length=512,
                                placeholder="Deixe vazio para manter; APAGAR para remover",
                            ),
                            disnake.ui.TextInput(
                                label="xAI / Grok API Key",
                                custom_id="xai_api_key",
                                style=disnake.TextInputStyle.paragraph,
                                required=False,
                                max_length=512,
                                placeholder="Deixe vazio para manter; APAGAR para remover",
                            ),
                            disnake.ui.TextInput(
                                label="Modelo OpenAI",
                                custom_id="openai_model",
                                required=False,
                                max_length=64,
                                placeholder=DEFAULT_OPENAI_MODEL,
                                value=str(current.get("openai_model") or current.get("model") or DEFAULT_OPENAI_MODEL)[:64],
                            ),
                            disnake.ui.TextInput(
                                label="Modelo xAI / Grok",
                                custom_id="xai_model",
                                required=False,
                                max_length=64,
                                placeholder=DEFAULT_XAI_MODEL,
                                value=str(current.get("xai_model") or current.get("grok_model") or DEFAULT_XAI_MODEL)[:64],
                            ),
                        ],
                    )

                async def callback(self, modal_inter: disnake.ModalInteraction):
                    values = getattr(modal_inter, "text_values", None) or getattr(modal_inter, "resolved_values", {})
                    cfg = db.get_document("ai_config") or {}
                    cfg.setdefault("openai_api_key_1", cfg.get("api_key") or "")
                    cfg.setdefault("openai_api_key_2", "")
                    cfg.setdefault("xai_api_key", cfg.get("grok_api_key") or "")
                    for field in ("openai_api_key_1", "openai_api_key_2", "xai_api_key"):
                        entered = "".join(str(values.get(field) or "").split())
                        if entered.upper() == "APAGAR":
                            cfg[field] = ""
                        elif entered:
                            cfg[field] = entered
                    cfg["openai_model"] = str(values.get("openai_model") or DEFAULT_OPENAI_MODEL).strip() or DEFAULT_OPENAI_MODEL
                    cfg["xai_model"] = str(values.get("xai_model") or DEFAULT_XAI_MODEL).strip() or DEFAULT_XAI_MODEL
                    # Compatibilidade com partes antigas que leem api_key/model.
                    cfg["api_key"] = cfg["openai_api_key_1"]
                    cfg["model"] = cfg["openai_model"]
                    cfg["enabled"] = bool(cfg["openai_api_key_1"] or cfg["openai_api_key_2"] or cfg["xai_api_key"])
                    cfg["ai_activation_migrated"] = True
                    cfg.setdefault("max_output_tokens", 12000)
                    db.save_document("ai_config", cfg)
                    clear_ai_cooldowns()
                    state = "ativada" if cfg["enabled"] else "desativada: informe ao menos uma chave"
                    await _safe_ephemeral(modal_inter, f"{getattr(emoji, 'correct', '✅')} APIs e modelos salvos. IA {state}.")

            await inter.response.send_modal(ApiModal())
            return

        if custom_id == "SistemaIA_Prompt":
            current = db.get_document("ai_config") or {}

            class PromptModal(disnake.ui.Modal):
                def __init__(self):
                    super().__init__(
                        title="Prompt da IA",
                        custom_id="SistemaIA_PromptModal",
                        components=[
                            disnake.ui.TextInput(
                                label="Prompt / personalidade",
                                custom_id="system_prompt",
                                style=disnake.TextInputStyle.paragraph,
                                required=False,
                                max_length=4000,
                                placeholder="Ex: Voce e o assistente da minha loja. Responda de forma clara e profissional.",
                                value=str(current.get("system_prompt") or "")[:4000],
                            )
                        ],
                    )

                async def callback(self, modal_inter: disnake.ModalInteraction):
                    cfg = db.get_document("ai_config") or {}
                    cfg["system_prompt"] = str(modal_inter.text_values.get("system_prompt") or "").strip()
                    db.save_document("ai_config", cfg)
                    await _safe_ephemeral(modal_inter, f"{getattr(emoji, 'correct', '✅')} Prompt salvo.")

            await inter.response.send_modal(PromptModal())
            return

        if custom_id == "SistemaIA_Testar":
            class TestModal(disnake.ui.Modal):
                def __init__(self):
                    super().__init__(
                        title="Testar IA",
                        custom_id="SistemaIA_TestModal",
                        components=[
                            disnake.ui.TextInput(
                                label="Pergunta",
                                custom_id="question",
                                style=disnake.TextInputStyle.paragraph,
                                max_length=1500,
                                placeholder="Escreva uma pergunta para testar a IA.",
                            )
                        ],
                    )

                async def callback(self, modal_inter: disnake.ModalInteraction):
                    await modal_inter.response.defer(ephemeral=True)
                    question = str(modal_inter.text_values.get("question") or "").strip()
                    clear_ai_cooldowns()
                    try:
                        answer, diag = await chamar_ia_detalhada(question, "SistemaIATest")
                    except Exception as exc:
                        print(f"[SistemaIA] Teste falhou: {type(exc).__name__}")
                        answer, diag = "", {"errors": ["falha interna"]}
                    if not answer:
                        await modal_inter.followup.send(
                            f"❌ {_public_ai_error(diag)}",
                            ephemeral=True,
                        )
                        return
                    provider = diag.get("provider") or "IA"
                    model = diag.get("model") or "modelo configurado"
                    chunks = [answer[i:i + 1800] for i in range(0, len(answer), 1800)] or [answer]
                    await modal_inter.followup.send(
                        f"🤖 **{provider} • `{model}`**\n\n{chunks[0]}",
                        ephemeral=True,
                    )
                    for chunk in chunks[1:6]:
                        await modal_inter.followup.send(chunk, ephemeral=True)

            await inter.response.send_modal(TestModal())
            return

        if custom_id == "SistemaIA_Toggle":
            await inter.response.defer(ephemeral=True)
            cfg = db.get_document("ai_config") or {}
            cfg["enabled"] = not cfg.get("enabled", False)
            cfg["ai_activation_migrated"] = True
            cfg.setdefault("openai_model", cfg.get("model") or DEFAULT_OPENAI_MODEL)
            cfg.setdefault("xai_model", DEFAULT_XAI_MODEL)
            cfg.setdefault("max_output_tokens", 12000)
            db.save_document("ai_config", cfg)
            clear_ai_cooldowns()
            await self._refresh_panel(inter)
            status_text = "ativada" if cfg["enabled"] else "desativada"
            await inter.followup.send(f"{getattr(emoji, 'correct', '✅')} IA {status_text}.", ephemeral=True)
            return

        if custom_id == "SistemaIA_Config":
            cfg = db.get_document("ai_config") or {}
            status = get_ai_status()
            await inter.response.send_message(
                f"**Status:** {status_label(status['enabled'])}\n"
                f"**OpenAI 1:** {_masked_status(cfg.get('openai_api_key_1') or cfg.get('api_key'))}\n"
                f"**OpenAI 2:** {_masked_status(cfg.get('openai_api_key_2'))}\n"
                f"**xAI / Grok:** {_masked_status(cfg.get('xai_api_key') or cfg.get('grok_api_key'))}\n"
                f"**OpenAI:** `{status['openai_model']}`\n"
                f"**Grok:** `{status['xai_model']}`\n"
                f"**Failover:** `OpenAI 1 → OpenAI 2 → xAI/Grok`\n"
                f"**Prompt:** `{'Configurado' if str(cfg.get('system_prompt') or '').strip() else 'Padrao'}`\n\n"
                f"Para conversar, marque {self.bot.user.mention if self.bot.user else '@bot'} e escreva a pergunta na mesma mensagem.",
                ephemeral=True,
            )

    @commands.Cog.listener("on_message")
    async def on_ai_mention(self, message: disnake.Message):
        if not self.bot.user or message.author.bot or not message.guild:
            return
        if not self.bot.user.mentioned_in(message):
            return

        status = get_ai_status()
        cfg = db.get_document("ai_config") or {}
        if not status["enabled"]:
            notice = "A IA foi desativada pelo Manager." if status.get("manager_disabled") else "A IA está desativada. O administrador pode ativá-la em `/painel` > Sistema IA."
            await message.reply(notice, mention_author=False)
            return
        if not (status["openai_1"] or status["openai_2"] or status["xai"]):
            await message.reply("A IA ainda não tem chave configurada. Peça ao administrador para abrir `/painel` > Sistema IA > APIs.", mention_author=False)
            return

        if message.id in self._mention_inflight:
            return
        self._mention_inflight.add(message.id)
        try:
            question = re.sub(rf"<@!?{self.bot.user.id}>", "", message.content or "").strip()
            if not question:
                await message.reply("Escreva a pergunta junto com a minha mencao.", mention_author=False)
                return

            try:
                async with message.channel.typing():
                    answer, diag = await chamar_ia_detalhada(question, "MentionChat")
            except Exception as exc:
                print(f"[SistemaIA] Mencao falhou: {type(exc).__name__}")
                answer, diag = "", {"errors": ["falha interna"]}

            if not answer:
                await message.reply(
                    _public_ai_error(diag),
                    mention_author=False,
                )
                return

            chunks = [answer[i:i + 1900] for i in range(0, len(answer), 1900)] or [answer]
            for index, chunk in enumerate(chunks[:10]):
                if index == 0:
                    await message.reply(chunk, mention_author=False)
                else:
                    await message.channel.send(chunk)
        finally:
            self._mention_inflight.discard(message.id)


def setup(bot):
    bot.add_cog(SistemaIAPanel(bot))
