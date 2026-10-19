from functions.bot_identity import configured_owner
import disnake
from disnake.ext import commands
import asyncio
import inspect
import time
import traceback

from functions.emoji import emoji
from functions.database import database as db
from functions.display_mode import get_bot_style, get_panel_layout
from functions.perms import perms
from functions.email_utils import owner_email_is_verified
from functions.message import message, embed_message
from functions.user_permissions import user_permissions
from functions.utils import utils
from functions.logger import logger

from .components import PainelComponents, PainelEmbed, BotConfigComponents, BotConfigEmbed, PainelGroupComponents, PainelGroupEmbed, PANEL_GROUP_IDS, get_panel_button_states
from .image import configured_banner, load_panel_image_file


PANEL_REFRESH_INTERVAL_SECONDS = 30
PANEL_REFRESH_TTL_SECONDS = 13 * 60


class PainelCommand(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self._panel_sessions = {}
        self._home_roots = {}
        self._panel_refresh_task = self.bot.loop.create_task(self._panel_refresh_loop())

    def _root_key(self, inter):
        message_id = getattr(getattr(inter, "message", None), "id", None)
        return (getattr(inter.user, "id", 0), message_id or 0)

    def _set_root(self, inter, configure):
        if not hasattr(self, "_home_roots"):
            self._home_roots = {}
        self._home_roots[self._root_key(inter)] = configure
        self._home_roots[(getattr(inter.user, "id", 0), 0)] = configure
        if len(self._home_roots) > 2000:
            self._home_roots = dict(list(self._home_roots.items())[-1000:])

    def _is_config_home(self, inter):
        return self._home_roots.get(self._root_key(inter), self._home_roots.get((getattr(inter.user, "id", 0), 0), False))

    def _home_components(self, inter, *args, **kwargs):
        builder = BotConfigComponents if self._is_config_home(inter) else PainelComponents
        return builder(inter, *args, **kwargs)

    def _home_embed(self, inter, *args, **kwargs):
        builder = BotConfigEmbed if self._is_config_home(inter) else PainelEmbed
        return builder(inter, *args, **kwargs)

    def _ensure_panel_system(self, panel_id):
        from functions.panel_registry import PANEL_SYSTEMS
        from functions.module_loader import load_feature
        from functions.plan import should_load_module
        entry = PANEL_SYSTEMS.get(panel_id)
        if not entry:
            return True
        extension, plan_key, cog_name = entry
        if plan_key and not should_load_module(plan_key):
            return False
        if not self.bot.get_cog(cog_name):
            load_feature(self.bot, extension, retry=True)
        return self.bot.get_cog(cog_name) is not None

    def cog_unload(self):
        if self._panel_refresh_task:
            self._panel_refresh_task.cancel()

    def _is_v2_components(self, components) -> bool:
        return bool(components and isinstance(components[0], disnake.ui.Container))

    def _is_invalid_emoji_error(self, error: disnake.HTTPException) -> bool:
        return getattr(error, "code", None) == 50035 and "emoji" in str(error).lower()

    def _is_embed_with_v2_flag_error(self, error: disnake.HTTPException) -> bool:
        text = str(error)
        return getattr(error, "code", None) == 50035 and "IS_COMPONENTS_V2" in text and "embeds" in text

    async def _delete_original_safely(self, inter: disnake.MessageInteraction) -> None:
        for method_name in ("delete_original_message", "delete_original_response"):
            method = getattr(inter, method_name, None)
            if not method:
                continue
            try:
                await method()
                return
            except Exception:
                pass

    async def _send_embed_followup(self, inter: disnake.MessageInteraction, embed=None, components=None):
        try:
            message = await inter.followup.send(embed=embed, components=components, ephemeral=True)
        except disnake.HTTPException as e:
            if components and self._is_invalid_emoji_error(e):
                logger.warning("Discord recusou um emoji do painel. Reenviando embed sem emojis.")
                components = self._strip_component_emojis(components)
                message = await inter.followup.send(embed=embed, components=components, ephemeral=True)
            else:
                raise
        await self._delete_original_safely(inter)
        return message

    async def _try_initial_defer(self, inter: disnake.ApplicationCommandInteraction) -> bool:
        if inter.response.is_done():
            return True

        try:
            await inter.response.defer(ephemeral=True)
            return True
        except disnake.HTTPException as e:
            code = getattr(e, "code", None)
            if code == 40060:
                return True
            if code == 10062:
                logger.warning("A interacao do /painel expirou antes do defer. Usando envio direto no canal como fallback.")
                return False
            raise
        except disnake.NotFound:
            logger.warning("A interacao do /painel expirou antes do defer. Usando envio direto no canal como fallback.")
            return False

    async def _send_channel_fallback(self, inter: disnake.ApplicationCommandInteraction, embed=None, components=None, file=None, content=None):
        channel = getattr(inter, "channel", None)
        if channel is None:
            return None

        kwargs = {}
        if file is not None:
            kwargs["file"] = file

        if self._is_v2_components(components):
            kwargs["flags"] = disnake.MessageFlags(is_components_v2=True)
            try:
                return await channel.send(components=components, **kwargs)
            except disnake.HTTPException as e:
                if self._is_invalid_emoji_error(e):
                    logger.warning("Discord recusou um emoji do painel. Reenviando fallback com ícones padrão.")
                    components = self._strip_component_emojis(components)
                    return await channel.send(components=components, **kwargs)
                raise

        try:
            return await channel.send(content=content, embed=embed, components=components, **kwargs)
        except disnake.HTTPException as e:
            if components and self._is_invalid_emoji_error(e):
                logger.warning("Discord recusou um emoji do painel. Reenviando fallback com ícones padrão.")
                components = self._strip_component_emojis(components)
                return await channel.send(content=content, embed=embed, components=components, **kwargs)
            raise

    async def _send_expired_permission_notice(self, inter: disnake.ApplicationCommandInteraction, text: str) -> None:
        channel = getattr(inter, "channel", None)
        if channel is None:
            return
        try:
            await channel.send(f"{getattr(inter.user, 'mention', '')} {text}", delete_after=12)
        except Exception:
            pass

    def _strip_component_emojis(self, components):
        # Quando um ID antigo é rejeitado, mantém ícones Unicode legíveis.
        fallback = {
            "pagamentos": "💳", "ponto": "🕒", "personalização": "🎨",
            "loja": "🛍️", "produto": "🛍️", "ticket": "🎫",
            "rendimento": "📊", "estoque": "📦", "equipe": "👥",
            "automaç": "🪄", "proteção": "🛡️", "configur": "⚙️",
            "comunidade": "👥", "sistema": "🧩", "voltar": "↩️",
        }
        def icon_for(item):
            label = str(getattr(item, "label", "") or "").lower()
            return next((icon for word, icon in fallback.items() if word in label), "✨")
        def repair(item):
            if hasattr(item, "emoji"):
                try:
                    item.emoji = icon_for(item)
                except Exception:
                    pass
            for option in getattr(item, "options", []) or []:
                try:
                    option.emoji = icon_for(option)
                except Exception:
                    pass
            for child in list(getattr(item, "children", []) or []):
                repair(child)
        for component in components or []:
            repair(component)
        return components

    def _embed_to_v2_components(self, embed: disnake.Embed = None, components=None):
        if self._is_v2_components(components):
            return components

        media_url = None
        if embed:
            media_url = getattr(getattr(embed, "image", None), "url", None)

        text_parts = []
        if embed:
            if embed.title:
                text_parts.append(f"# {embed.title}")
            if embed.description:
                text_parts.append(str(embed.description))
            for field in getattr(embed, "fields", []) or []:
                text_parts.append(f"**{field.name}**\n{field.value}")

        if not text_parts:
            text_parts.append("Painel")

        container_children = []
        if media_url:
            container_children.append(
                disnake.ui.MediaGallery(
                    disnake.MediaGalleryItem(
                        media_url,
                        description="Painel de gerenciamento",
                    )
                )
            )
            container_children.append(disnake.ui.Separator(spacing=disnake.SeparatorSpacing.small))

        container_children.append(disnake.ui.TextDisplay("\n\n".join(text_parts)[:4000]))
        for component in components or []:
            if isinstance(component, disnake.ui.Container):
                continue
            container_children.append(component)

        converted = [disnake.ui.Container(*container_children)]
        converted.extend([component for component in components or [] if isinstance(component, disnake.ui.Container)])
        return converted

    async def _edit_original_response(self, inter: disnake.MessageInteraction, embed=None, components=None, file=None, **kwargs):
        if file is not None:
            kwargs["file"] = file
            kwargs.setdefault("attachments", [])

        if embed is not None and not self._is_v2_components(components) and self._get_mode() != "embed":
            components = self._embed_to_v2_components(embed, components)
            embed = None

        if self._is_v2_components(components):
            kwargs.setdefault("flags", disnake.MessageFlags(is_components_v2=True))
            try:
                return await inter.edit_original_response(content=None, embed=None, components=components, **kwargs)
            except disnake.HTTPException as e:
                if self._is_invalid_emoji_error(e):
                    logger.warning("Discord recusou um emoji do painel. Reenviando componentes com ícones padrão.")
                    components = self._strip_component_emojis(components)
                    return await inter.edit_original_response(content=None, embed=None, components=components, **kwargs)
                raise

        try:
            return await inter.edit_original_response(content=None, embed=embed, components=components, **kwargs)
        except disnake.HTTPException as e:
            if embed is not None and self._is_embed_with_v2_flag_error(e):
                logger.warning("Mensagem original estava em Components V2. Reenviando painel embed em follow-up.")
                return await self._send_embed_followup(inter, embed=embed, components=components)
            if components and self._is_invalid_emoji_error(e):
                logger.warning("Discord recusou um emoji do painel. Reenviando componentes com ícones padrão.")
                components = self._strip_component_emojis(components)
                return await inter.edit_original_response(content=None, embed=embed, components=components, **kwargs)
            raise

    async def _edit_original_message(self, inter: disnake.MessageInteraction, embed=None, components=None, file=None, **kwargs):
        if file is not None:
            kwargs["file"] = file
            kwargs.setdefault("attachments", [])

        if embed is not None and not self._is_v2_components(components) and self._get_mode() != "embed":
            components = self._embed_to_v2_components(embed, components)
            embed = None

        if self._is_v2_components(components):
            kwargs.setdefault("flags", disnake.MessageFlags(is_components_v2=True))
            try:
                return await inter.edit_original_message(content=None, embed=None, components=components, **kwargs)
            except disnake.HTTPException as e:
                if self._is_invalid_emoji_error(e):
                    logger.warning("Discord recusou um emoji do painel. Reenviando componentes com ícones padrão.")
                    components = self._strip_component_emojis(components)
                    return await inter.edit_original_message(content=None, embed=None, components=components, **kwargs)
                raise

        try:
            return await inter.edit_original_message(content=None, embed=embed, components=components, **kwargs)
        except disnake.HTTPException as e:
            if embed is not None and self._is_embed_with_v2_flag_error(e):
                logger.warning("Mensagem original estava em Components V2. Reenviando painel embed em follow-up.")
                return await self._send_embed_followup(inter, embed=embed, components=components)
            if components and self._is_invalid_emoji_error(e):
                logger.warning("Discord recusou um emoji do painel. Reenviando componentes com ícones padrão.")
                components = self._strip_component_emojis(components)
                return await inter.edit_original_message(content=None, embed=embed, components=components, **kwargs)
            raise

    async def _defer_message_update(self, inter: disnake.MessageInteraction) -> None:
        if inter.response.is_done():
            return
        try:
            await inter.response.defer(with_message=False)
        except (disnake.NotFound, disnake.HTTPException):
            pass

    async def _apply_panel_result(self, inter: disnake.MessageInteraction, result):
        if inspect.isawaitable(result):
            result = await result

        if result is None:
            return

        await self._defer_message_update(inter)

        if isinstance(result, tuple):
            if len(result) == 2 and isinstance(result[0], disnake.Embed):
                embed, components = result
                return await self._edit_original_message(inter, embed=embed, components=components)

            components = []
            for item in result:
                if isinstance(item, (list, tuple)):
                    components.extend(item)
                else:
                    components.append(item)
            return await self._edit_original_message(inter, components=components)

        if isinstance(result, dict):
            embed = result.get("embed")
            components = result.get("components")
            file = result.get("file")
            extra = {
                key: value
                for key, value in result.items()
                if key not in {"content", "embed", "embeds", "components", "file"}
            }

            if "embeds" in result:
                return await inter.edit_original_message(
                    content=None,
                    embeds=result["embeds"],
                    components=components,
                    **extra,
                )

            return await self._edit_original_message(
                inter,
                embed=embed,
                components=components,
                file=file,
                **extra,
            )

        if isinstance(result, list):
            return await self._edit_original_message(inter, components=result)

    async def _send_panel_error(self, inter: disnake.MessageInteraction, detail: str = "Erro ao abrir este painel.") -> None:
        try:
            if not inter.response.is_done():
                await inter.response.send_message(f"{emoji.wrong} {detail}", ephemeral=True)
            else:
                await inter.followup.send(f"{emoji.wrong} {detail}", ephemeral=True)
        except Exception:
            pass

    async def _run_panel_method(self, inter: disnake.MessageInteraction, method):
        try:
            await self._defer_message_update(inter)
            return await self._apply_panel_result(inter, method(inter))
        except Exception as e:
            logger.error(f"Erro ao executar painel `{getattr(method, '__name__', method)}`: {e}\n{traceback.format_exc()}")
            await self._send_panel_error(inter, "Erro ao abrir este painel. O erro foi registrado no console.")

    def _can_user_access_panel(self, user_id: str, panel_id: str) -> bool:
        if str(user_id) == perms.get_owner_id():
            return True
        if owner_email_is_verified(user_id):
            return True
        if str(user_id) not in perms.get_all_users():
            return False
        panel_id = {"Painel_Pagamentos": "Painel_Configuracoes", "Painel_BaterPonto": "Painel_BatePonto"}.get(panel_id, panel_id)
        return user_permissions.can_access_panel(str(user_id), panel_id)

    def _get_mode(self) -> str:
        # A home administrativa tem apresentação consistente com os comandos
        # /painel, /panel e /botconfig, independentemente do modo da vitrine.
        return "components"

    def _panel_banner_url(self) -> str | None:
        url = configured_banner()
        return url if url.startswith("https://") else None

    def _get_style(self) -> str:
        return "full_v2"

    def _get_primary_color_hex(self) -> str | None:
        colors = db.get_document("custom_colors")
        return colors.get("primary") if colors else None

    def _is_owner(self, user_id: str) -> bool:
        config = db.obter("config.json") or {}
        owner_id = configured_owner(config)
        return str(user_id) == str(owner_id) or owner_email_is_verified(user_id)

    def _panel_session_key(self, inter) -> tuple:
        guild = getattr(inter, "guild", None)
        guild_id = getattr(guild, "id", None) or getattr(inter, "guild_id", None) or 0
        user = getattr(inter, "user", None) or getattr(inter, "author", None)
        user_id = getattr(user, "id", None) or 0
        return (guild_id, user_id)

    def _register_panel_session(self, inter, edit_kind: str, mode: str, style: str, show_header_image: bool, panel_layout: str | None = None) -> None:
        key = self._panel_session_key(inter)
        if not key[1]:
            return

        self._panel_sessions[key] = {
            "inter": inter,
            "kind": edit_kind,
            "mode": mode,
            "style": style,
            "panel_layout": panel_layout or get_panel_layout(),
            "show_header_image": show_header_image,
            "expires_at": time.monotonic() + PANEL_REFRESH_TTL_SECONDS,
        }

    def _unregister_panel_session(self, inter) -> None:
        self._panel_sessions.pop(self._panel_session_key(inter), None)

    async def _build_live_panel_payload(self, inter, mode: str, style: str, show_header_image: bool, panel_layout: str | None = None) -> dict:
        primary_color_hex = self._get_primary_color_hex()
        button_states = get_panel_button_states()
        panel_layout = panel_layout or get_panel_layout()

        if mode == "embed":
            embed, components = self._home_embed(inter, primary_color_hex, button_states, panel_layout=panel_layout)
            banner_url = self._panel_banner_url()
            if banner_url:
                embed.set_image(url=banner_url)
            return {"embed": embed, "components": components}

        if style == "hybrid":
            embed, components = self._home_embed(inter, primary_color_hex, button_states, panel_layout=panel_layout)
            if show_header_image:
                embed.set_image(url="attachment://painel_sistema.png")
            return {"components": self._embed_to_v2_components(embed, components)}

        return {
            "components": self._home_components(
                inter,
                primary_color_hex,
                button_states,
                show_header_image=self._panel_banner_url() or False,
                panel_layout=panel_layout,
            )
        }

    async def _refresh_panel_session(self, key, session: dict) -> bool:
        if time.monotonic() >= session.get("expires_at", 0):
            return False

        inter = session.get("inter")
        if inter is None:
            return False

        try:
            payload = await self._build_live_panel_payload(
                inter,
                session.get("mode") or self._get_mode(),
                session.get("style") or self._get_style(),
                bool(session.get("show_header_image")),
                session.get("panel_layout") or get_panel_layout(),
            )
            if session.get("kind") == "message":
                await self._edit_original_message(inter, **payload)
            else:
                await self._edit_original_response(inter, **payload)
            return True
        except (disnake.NotFound, disnake.HTTPException) as e:
            logger.debug(f"Parando auto refresh do /painel para {key}: {e}")
            return False
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.warning(f"Erro ao atualizar uptime/ping do /painel: {e}")
            return False

    async def _panel_refresh_loop(self) -> None:
        await self.bot.wait_until_ready()
        while not self.bot.is_closed():
            await asyncio.sleep(PANEL_REFRESH_INTERVAL_SECONDS)
            if not self._panel_sessions:
                continue

            for key, session in list(self._panel_sessions.items()):
                keep = await self._refresh_panel_session(key, session)
                if not keep:
                    self._panel_sessions.pop(key, None)

    async def _show_panel_group(self, inter: disnake.MessageInteraction, group_id: str) -> None:
        primary_color_hex = self._get_primary_color_hex()
        button_states = get_panel_button_states()
        await self._defer_message_update(inter)
        if self._get_mode() == "embed":
            embed, components = PainelGroupEmbed(inter, group_id, primary_color_hex, button_states)
            await self._edit_original_message(inter, embed=embed, components=components)
        else:
            await self._edit_original_message(
                inter,
                components=PainelGroupComponents(inter, group_id, primary_color_hex, button_states),
            )

    @commands.slash_command(
        name="painel",
        description="Abre o painel de controle do bot.",
        guild_ids=utils.obter_guild_ids(),
    )
    async def painel(self, inter: disnake.ApplicationCommandInteraction):
        await self._open_home(inter, False)

    @commands.slash_command(
        name="panel",
        description="Abre o painel de controle do bot.",
        guild_ids=utils.obter_guild_ids(),
    )
    async def panel(self, inter: disnake.ApplicationCommandInteraction):
        await self._open_home(inter, False)

    async def _open_home(self, inter, configure=False):
        self._set_root(inter, configure)
        if not await self._try_initial_defer(inter):
            await self._send_expired_permission_notice(inter, "O comando expirou. Abra /painel ou /botconfig novamente.")
            return
        try:
            if not await perms.check(inter.user.id):
                await self._send_panel_error(inter, "Você não tem permissão para usar este comando.")
                return
            banner = self._panel_banner_url()
            components = self._home_components(inter, get_panel_button_states(), show_header_image=banner or False)
            await self._edit_original_response(inter, components=components)
            self._register_panel_session(inter, "response", "components", "full_v2", bool(banner), get_panel_layout())
        except Exception as error:
            logger.error(f"Erro ao abrir /{'botconfig' if configure else 'painel'}: {type(error).__name__}")
            await self._send_panel_error(inter, "Não foi possível abrir o painel. Consulte os logs do bot.")

    @commands.slash_command(name="botconfig", description="Configura loja, tickets e sistemas do bot.", guild_ids=utils.obter_guild_ids())
    async def botconfig(self, inter: disnake.ApplicationCommandInteraction):
        await self._open_home(inter, True)

    @commands.Cog.listener("on_message_interaction")
    async def Painel_Button_Listener(self, inter: disnake.MessageInteraction):
        custom_id = getattr(inter.component, "custom_id", "")
        if custom_id == "Painel_Select" or not (custom_id.startswith("Painel") or custom_id == "BotConfigInicial"):
            return

        panel_id = custom_id
        if not await perms.check(inter.user.id):
            await self._send_panel_error(inter, "Você não tem permissão para acessar este painel.")
            return
        if panel_id in PANEL_GROUP_IDS:
            self._set_root(inter, True)
            self._unregister_panel_session(inter)
            await self._show_panel_group(inter, panel_id)
            return

        if panel_id not in {"PainelInicial", "PainelOperacoes", "BotConfigInicial"} and not self._can_user_access_panel(inter.user.id, panel_id):
            await inter.response.send_message(f"{emoji.wrong} Você não tem permissão para acessar este painel.", ephemeral=True)
            return

        if panel_id != "PainelInicial":
            self._unregister_panel_session(inter)

        if panel_id in {"PainelInicial", "PainelOperacoes", "BotConfigInicial"}:
            if panel_id != "PainelInicial":
                self._set_root(inter, panel_id == "BotConfigInicial")
            await self._defer_message_update(inter)
            banner = self._panel_banner_url()
            components = self._home_components(inter, get_panel_button_states(), show_header_image=banner or False)
            await self._edit_original_message(inter, components=components)
            self._register_panel_session(inter, "message", "components", "full_v2", bool(banner), get_panel_layout())
            return

        if not self._ensure_panel_system(panel_id):
            await self._send_panel_error(inter, "Este recurso está indisponível no momento ou não pertence ao plano. A falha de carregamento foi registrada no console; os outros sistemas continuam disponíveis.")
            return

        if inter.component.custom_id == "Painel_Protection":
            if not self._is_owner(inter.user.id):
                await inter.response.send_message(f"{emoji.wrong} Apenas o dono do bot pode acessar esta funcionalidade.", ephemeral=True)
                return
            protection_cog = self.bot.get_cog("ProtectionCog")
            if protection_cog:
                await protection_cog.display_protection_panel(inter)
            return

        if inter.component.custom_id == "Painel_Cloud":
            if not self._is_owner(inter.user.id):
                await inter.response.send_message(f"{emoji.wrong} Apenas o dono do bot pode acessar esta funcionalidade.", ephemeral=True)
                return
            cloud_cog = self.bot.get_cog("Cloud")
            if cloud_cog:
                await cloud_cog.display_cloud_panel(inter)
            return

        if panel_id == "Painel_Loja":
            loja_cog = self.bot.get_cog("Loja")
            if not loja_cog:
                await inter.response.send_message(f"{emoji.wrong} O painel de loja nao esta carregado.", ephemeral=True)
                return
            await self._run_panel_method(inter, loja_cog.panel)
            return

        if panel_id == "Painel_Personalizacao":
            personalizacao_cog = self.bot.get_cog("Personalizacao")
            if not personalizacao_cog:
                await inter.response.send_message(f"{emoji.wrong} O painel de themes nao esta carregado.", ephemeral=True)
                return

            mode = self._get_mode()
            if mode == "embed":
                await embed_message.wait(inter, send=False)
                embed, components = personalizacao_cog.personalizacao_embed(inter)
                await self._edit_original_message(inter, embed=embed, components=components)
            else:
                await message.wait(inter, send=False)
                await self._edit_original_message(inter, components=personalizacao_cog.personalizacao_components(inter))
            return

        if panel_id == "Painel_Configuracoes":
            settings_cog = self.bot.get_cog("Settings")
            method = getattr(settings_cog, "display_configuracoes_panel", None) if settings_cog else None
            if not method:
                await inter.response.send_message(f"{emoji.wrong} O painel de configuracoes nao esta carregado.", ephemeral=True)
                return
            await self._run_panel_method(inter, method)
            return

        panel_map = {
            "Painel_Automacoes": ("AutomationModulesCog", "display_automations_panel"),
            "Painel_Automações": ("AutomationModulesCog", "display_automations_panel"),
            "Painel_Economia": ("Economia", "display_economia_panel"),
            "Painel_Comunidade": ("Comunidade", "display_comunidade_panel"),
            "Painel_Ferramentas": ("Ferramentas", "display_ferramentas_panel"),
            "Painel_Parcerias": ("Parcerias", "display_parcerias_panel"),
            "Painel_Ticket": ("TicketConfigCog", "display_ticket_panel"),
            "Painel_Pagamentos": ("ConfigurarPagamentos", "display_payments_panel"),
            "Painel_BaterPonto": ("BatePontoPanel", "display_clock_panel"),
            "Painel_Middleman": ("MiddlemanPanel", "display_middleman_panel"),
            "Painel_Sorteios": ("Giveaways", "display_giveaways_panel"),
            "Painel_Giveaways": ("Giveaways", "display_giveaways_panel"),
            "Painel_Rendimentos": ("RendimentosSystem", "panel"),
            "Painel_BoasVindas": ("BoasVindasPanel", "display_boasvindas_panel"),
            "Painel_GiftCard": ("GiftCardPanel", "display_giftcard_panel"),
            "Painel_SistemaIA": ("SistemaIAPanel", "display_sistemaai_panel"),
            "Painel_Moderacao": ("ModeradorPanel", "display_moderacao_panel"),
            "Painel_Verificacao": ("VerificacaoPanel", "display_verificacao_panel"),
            "Painel_AntiFraude": ("AntiFraudePanel", "display_antifraud_panel"),
            "Painel_ScamDetector": ("ScamDetectorPanel", "display_scam_detector_panel"),
            "Painel_AutoSetup": ("AutoSetupPanel", "display_auto_setup_panel"),
            "Painel_GIFs": ("GIFsPanel", "display_gifs_panel"),
            "Painel_Ranking": ("RanksPanel", "display_ranking_panel"),
            "Painel_Engajamento": ("SocialSystemsPanel", "display_engagement_panel"),
            "Painel_Instagram": ("SocialSystemsPanel", "display_instagram_panel"),
            "Painel_Organizador": ("ServerOrganizerPanel", "display_server_organizer_panel"),
            "Painel_FiveM": ("FiveMSystemPanel", "display_fivem_panel"),
            "Painel_BatePonto": ("BatePontoPanel", "display_bateponto_panel"),
            "Painel_Stock": ("StockPanel", "display_stock_panel"),
            "Painel_Feedback": ("FeedbackPanel", "display_feedback_panel"),
        }

        panel_entry = panel_map.get(panel_id)
        if not panel_entry:
            await inter.response.send_message(f"{emoji.wrong} Painel nao encontrado ou ainda nao conectado.", ephemeral=True)
            return

        cog_name, method_name = panel_entry
        cog = self.bot.get_cog(cog_name)
        method = getattr(cog, method_name, None) if cog else None
        if not method:
            await inter.response.send_message(f"{emoji.wrong} O sistema `{cog_name}` nao esta carregado.", ephemeral=True)
            return

        await self._run_panel_method(inter, method)

    @commands.Cog.listener("on_message_interaction")
    async def Painel_Dropdown_Listener(self, inter: disnake.MessageInteraction):
        if inter.component.custom_id != "Painel_Select":
            return
        choice = inter.values[0] if inter.values else "none"
        if choice == "none":
            await self._defer_message_update(inter)
            return
        from types import SimpleNamespace
        class SelectedInteraction:
            component = SimpleNamespace(custom_id=choice)
            def __getattr__(self, name):
                return getattr(inter, name)
        await self.Painel_Button_Listener(SelectedInteraction())
