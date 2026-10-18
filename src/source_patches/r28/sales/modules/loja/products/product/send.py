import disnake
from disnake.ext import commands
from functions.database import database as db
from functions.emoji import emoji
from functions.text_utils import wrap_text
from functions.utils import utils
from PIL import Image
from io import BytesIO
import requests
import requests.exceptions
import re
from decimal import Decimal, InvalidOperation

from modules.loja.cart.product_availability import selectable_fields
from modules.loja.cart.stock_manager import StockManager
from .storefront import (
    PUBLIC_LAYOUT_MODE,
    automatic_delivery_emoji,
    button_label as storefront_button_label,
    is_automatic_delivery,
    options_hint,
)


class SendProduct(commands.Cog):
    """Sistema simplificado de envio de produtos - Legacy e Container"""
    
    def __init__(self, bot: commands.Bot):
        self.bot = bot
    
    def _is_valid_image_url(self, url: str) -> bool:
        """Valida se a URL é uma URL de imagem válida e acessível"""
        if not url or not isinstance(url, str):
            return False
        
        # Verificar se é uma URL válida
        url_pattern = re.compile(
            r'^https?://'  # http:// ou https://
            r'(?:(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,6}\.?|'  # domínio
            r'localhost|'  # localhost
            r'\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})'  # IP
            r'(?::\d+)?'  # porta opcional
            r'(?:/?|[/?]\S+)$', re.IGNORECASE)
        
        if not url_pattern.match(url):
            return False
        
        # Verificar extensões de imagem comuns
        image_extensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']
        url_lower = url.lower()
        if not any(url_lower.endswith(ext) or ext in url_lower.split('?')[0] for ext in image_extensions):
            # Pode ser uma URL sem extensão explícita, tentar validar via HEAD request
            try:
                resp = requests.head(url, timeout=5, allow_redirects=True)
                content_type = resp.headers.get('content-type', '').lower()
                if 'image' not in content_type:
                    return False
            except Exception:
                return False
        
        return True
    
    def _format_price(self, price: float) -> str:
        """Formata preço para padrão brasileiro"""
        try:
            amount = Decimal(str(price))
            if not amount.is_finite():
                raise InvalidOperation
        except (InvalidOperation, TypeError, ValueError):
            amount = Decimal("0")
        return f"R$ {amount:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    
    def _safe_get_emoji(self, emoji_str, fallback="🛒"):
        """Valida e retorna emoji seguro, usando fallback se inválido"""
        if not emoji_str:
            return fallback
        
        if isinstance(emoji_str, str):
            # Se for emoji unicode simples, retornar direto
            if len(emoji_str) <= 2 and not emoji_str.startswith("<"):
                return emoji_str
            # Se for formato de emoji customizado (<:name:id> ou <a:name:id>)
            if emoji_str.startswith("<"):
                try:
                    partial_emoji = disnake.PartialEmoji.from_str(emoji_str)
                    # Validar se tem ID válido
                    if partial_emoji.id:
                        return partial_emoji
                    else:
                        return fallback
                except:
                    return fallback
            # Nomes/atalhos como ":cart:" não são emojis válidos para botões.
            return emoji_str if any(ord(char) > 127 for char in emoji_str) else fallback
        
        # Se já for um objeto PartialEmoji, validar
        if isinstance(emoji_str, disnake.PartialEmoji):
            # Se não tem ID, pode ser inválido
            if not emoji_str.id:
                return fallback
            return emoji_str
        
        return fallback
    
    def _create_buy_button(self, product_id: str) -> list:
        """Cria botões de compra e dúvida (se configurado)"""
        # Obter produto para pegar configuração do botão customizado
        products = db.get_document("loja_products")
        product = products.get(product_id) if product_id else {}
        
        info = product.get("info", {}) if product else {}
        button_config = info.get("buy_button", {})
        button_label = storefront_button_label(button_config.get("label"), len((product or {}).get("campos") or {}), button_config.get("customized") is True)
        button_emoji_str = button_config.get("emoji", emoji.cart)
        
        # Preparar emoji do botão usando função segura
        btn_emoji = self._safe_get_emoji(button_emoji_str)
        
        # Verificar se o botão de dúvidas está habilitado
        doubt_config = db.get_document("loja_doubt_button")
        
        buttons = [
            disnake.ui.Button(
                label=button_label,
                emoji=btn_emoji,
                style=disnake.ButtonStyle.grey,
                custom_id=f"buy_product:{product_id}"
            )
        ]
        
        # Adicionar botão de dúvidas se estiver habilitado
        if doubt_config.get("enabled") and doubt_config.get("channel_id"):
            doubt_emoji = doubt_config.get("button_emoji")
            if doubt_emoji and isinstance(doubt_emoji, str) and doubt_emoji.startswith("<"):
                try:
                    doubt_emoji = disnake.PartialEmoji.from_str(doubt_emoji)
                except:
                    doubt_emoji = "❓"
            elif not doubt_emoji:
                doubt_emoji = "❓"
            
            buttons.append(
                disnake.ui.Button(
                    label=doubt_config.get("button_label", "Dúvidas"),
                    emoji=doubt_emoji,
                    style=disnake.ButtonStyle.secondary,
                    custom_id="product_doubt_button"
                )
            )
        
        return [disnake.ui.ActionRow(*buttons)]
    
    def _build_legacy_embed(self, product: dict, guild: disnake.Guild, formatted_desc: bool = True) -> disnake.Embed:
        """Constrói embed no modo Legacy com footer do servidor
        formatted_desc=True -> descrição completa com quebras de linha
        formatted_desc=False -> descrição padrão Discord (sem formatação especial)
        """
        product_name = product.get("name", "Produto")
        description = product.get("info", {}).get("description", "")
        hex_color = product.get("info", {}).get("hex_color")
        banner = product.get("info", {}).get("banner")
        campos = product.get("campos", {})
        
        # Calcular preços
        campos = selectable_fields(str(product.get("id") or ""), product, StockManager.get_available_stock)
        prices = [campo.get("price", 0) for campo in campos.values()]
        min_price = min(prices) if prices else 0
        max_price = max(prices) if prices else 0
        
        if min_price == max_price:
            price_text = self._format_price(min_price)
        else:
            price_text = f"{self._format_price(min_price)} - {self._format_price(max_price)}"
        
        # Criar embed
        embed_kwargs = {}
        if hex_color:
            try:
                embed_kwargs["color"] = disnake.Color(int(hex_color.replace("#", ""), 16))
            except:
                pass
        
        # Aplicar quebra de linha se formatada
        if formatted_desc and description:
            description = wrap_text(description, max_line_length=50)
        
        embed = disnake.Embed(
            title=product_name,
            description=description if description else "Produto disponível para compra",
            **embed_kwargs
        )
        
        # Adicionar informações
        embed.add_field(
            name=f"{emoji.dollar} Preço",
            value=f"`{price_text}`",
            inline=True
        )
        
        # Obter preferências de exibição
        info = product.get("info", {})
        display_prefs = info.get("display_preferences", {})
        show_options = display_prefs.get("show_options", True)
        show_sales = display_prefs.get("show_sales", True)
        
        # Adicionar opções primeiro (se habilitado)
        if show_options:
            embed.add_field(
                name=f"{emoji.embed} Opções",
                value=f"`{len(campos)} disponível`" if len(campos) == 1 else f"`{len(campos)} disponíveis`",
                inline=True
            )
        
        # Adicionar vendas depois (se habilitado)
        if show_sales:
            purchases_count = len(info.get("purchasesIds", []))
            if purchases_count > 0:
                embed.add_field(
                    name=f"{emoji.dollar} Vendas",
                    value=f"`{purchases_count} {'venda realizada' if purchases_count == 1 else 'vendas realizadas'}`",
                    inline=True
                )
        
        # Banner - validar URL antes de usar
        if banner and self._is_valid_image_url(banner):
            embed.set_image(url=banner)
        
        # Footer com informações do servidor
        icon_url = guild.icon.url if guild.icon else None
        embed.set_footer(text=guild.name, icon_url=icon_url)
        embed.timestamp = disnake.utils.utcnow()
        
        return embed
    
    def _build_container(self, product: dict, image_inside: bool = True, product_id: str = "", formatted_desc: bool = True, banner_gallery: disnake.ui.MediaGallery | None = None, wrap_len: int | None = None, force_emoji_cart: bool = False) -> list:
        """Vitrine pública única em Components V2.

        ``image_inside`` continua na assinatura para aceitar registros/interações
        antigos, mas o R28 sempre põe o banner dentro do cartão. Assim as opções
        históricas "Legacy", "imagem fora" e "imagem dentro" deixam de produzir
        vitrines diferentes.
        """
        info = product.get("info") or {}
        prefs = info.get("display_preferences") or {}
        campos = selectable_fields(product_id, product, StockManager.get_available_stock)
        product_name = str(product.get("name") or "Produto")[:100]
        description = str(info.get("description") or "").strip()
        banner = info.get("banner")
        footer = str(info.get("footer") or "").strip()
        prices = []
        for field in campos.values():
            try:
                price = Decimal(str(field.get("price", 0)))
                if price.is_finite():
                    prices.append(price)
            except (InvalidOperation, TypeError, ValueError):
                continue

        items = []
        gallery = banner_gallery
        if gallery is None and banner and self._is_valid_image_url(banner):
            gallery = disnake.ui.MediaGallery(disnake.MediaGalleryItem(media=banner))
        if gallery is not None:
            items.append(gallery)

        if is_automatic_delivery(info.get("delivery_type")):
            delivery_emoji = "🟢" if force_emoji_cart else automatic_delivery_emoji(getattr(emoji, "db", {}))
            items.append(disnake.ui.TextDisplay(f"-# {delivery_emoji} Entrega Automática!"))

        items.append(disnake.ui.TextDisplay(f"## {product_name}"))
        if description:
            if formatted_desc:
                description = wrap_text(description, max_line_length=wrap_len or 82)
            # Apenas o texto exibido recebe a formatação secundária.
            subtle_lines = [f"-# {line}" if line and not line.startswith("-# ") else line for line in description.splitlines()]
            items.append(disnake.ui.TextDisplay("\n".join(subtle_lines)[:1900]))

        details = []
        if prefs.get("show_options", True):
            details.append(f"{len(campos)} {'opção disponível' if len(campos) == 1 else 'opções disponíveis'}")
        if prefs.get("show_stock", False) and is_automatic_delivery(info.get("delivery_type")) and campos:
            counts = [StockManager.get_available_stock(product_id, field_id) for field_id in campos]
            if any(count == 999999 for count in counts):
                details.append("Estoque disponível")
            else:
                details.append(f"{sum(counts)} em estoque")
        if prefs.get("show_sales", True):
            sales = len(info.get("purchasesIds") or [])
            if sales:
                details.append(f"{sales} {'venda' if sales == 1 else 'vendas'}")
        if details:
            items.append(disnake.ui.TextDisplay("-# " + " · ".join(details)))

        items.append(disnake.ui.Separator(spacing=disnake.SeparatorSpacing.large))
        button_config = info.get("buy_button") or {}
        button_label = storefront_button_label(button_config.get("label"), len(campos), button_config.get("customized") is True)
        button_emoji = "🛒" if force_emoji_cart else self._safe_get_emoji(button_config.get("emoji"))
        button = disnake.ui.Button(
            label=button_label[:80], emoji=button_emoji, style=disnake.ButtonStyle.secondary,
            custom_id=f"buy_product:{product_id}", disabled=not bool(product_id and campos),
        )
        price_line = f"**A partir de {self._format_price(min(prices))}**\n" if prices and prefs.get("show_price", True) else ""
        items.append(disnake.ui.Section(
            disnake.ui.TextDisplay(f"{price_line}-# {options_hint(button_label)}"),
            accessory=button,
        ))
        if footer:
            items.append(disnake.ui.Separator(spacing=disnake.SeparatorSpacing.large))
            items.append(disnake.ui.TextDisplay(f"-# {footer[:500]}"))

        accent = str(info.get("hex_color") or product.get("color") or "").strip().lstrip("#")
        container_kwargs = {}
        if re.fullmatch(r"[0-9A-Fa-f]{6}", accent):
            container_kwargs["accent_colour"] = disnake.Colour(int(accent, 16))
        container = disnake.ui.Container(*items, **container_kwargs)
        return [container]

    def _build_channel_selector(self, product_id: str, guild: disnake.Guild) -> disnake.ui.Container:
        """Constrói seletor de canal onde a mensagem será enviada"""
        colors = db.get_document("custom_colors")
        primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
        container_kwargs = {}
        if primary_color_hex:
            container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
        
        return disnake.ui.Container(
            disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Selecionar Canal**"),
            disnake.ui.Separator(),
            disnake.ui.TextDisplay(
                "Escolha o canal onde deseja publicar a mensagem do produto:\n"
                "-# Selecione um canal de texto do servidor"
            ),
            disnake.ui.ActionRow(
                disnake.ui.ChannelSelect(
                    placeholder="Selecione o canal",
                    custom_id=f"select_channel:{product_id}",
                    channel_types=[disnake.ChannelType.text]
                )
            ),
            **container_kwargs
        )
    
    def _build_mode_selector(self, product_id: str, channel_id: str) -> disnake.ui.Container:
        """Constrói seletor de modo (Legacy/Container)"""
        colors = db.get_document("custom_colors")
        primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
        container_kwargs = {}
        if primary_color_hex:
            container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
        
        return disnake.ui.Container(
            disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Escolher Modo**"),
            disnake.ui.Separator(),
            disnake.ui.TextDisplay(
                "Escolha o modo de exibição do produto:\n"
                "-# **Modo Legacy**: Embed tradicional com informações do produto\n"
                "-# **Modo Container**: Escolha o posicionamento da imagem (dentro ou fora)"
            ),
            disnake.ui.ActionRow(
                disnake.ui.StringSelect(
                    placeholder="Selecione o modo de exibição",
                    custom_id=f"send_mode_select:{product_id}:{channel_id}",
                    options=[
                        disnake.SelectOption(
                            label="Modo Legacy",
                            value="legacy",
                            description="Embed tradicional com informações do produto",
                            emoji=emoji.embed
                        ),
                        disnake.SelectOption(
                            label="Container (Imagem Fora)",
                            value="container_outside",
                            description="Container com imagem posicionada fora",
                            emoji=emoji.image if hasattr(emoji, 'image') else None
                        ),
                        disnake.SelectOption(
                            label="Container (Imagem Dentro)",
                            value="container_inside",
                            description="Container com imagem posicionada dentro",
                            emoji=emoji.image if hasattr(emoji, 'image') else None
                        )
                    ]
                )
            ),
            **container_kwargs
        )

    def _build_size_selector(self, product_id: str, channel_id: str, mode: str) -> disnake.ui.Container:
        colors = db.get_document("custom_colors")
        primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
        container_kwargs = {}
        if primary_color_hex:
            container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))

        return disnake.ui.Container(
            disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Escolher Tamanho da Imagem**"),
            disnake.ui.Separator(),
            disnake.ui.TextDisplay(
                "Selecione o tamanho do banner que será usado na mensagem:\n"
                "-# Small: menor largura (ideal para compactar)\n"
                "-# Medium: largura média (ex. 512px)\n"
                "-# Normal: tamanho original"
            ),
            disnake.ui.ActionRow(
                disnake.ui.Button(
                    label="Small",
                    emoji=emoji.image if hasattr(emoji, 'image') else None,
                    style=disnake.ButtonStyle.grey,
                    custom_id=f"send_select_desc_format:{mode}:small:{product_id}:{channel_id}"
                ),
                disnake.ui.Button(
                    label="Medium",
                    emoji=emoji.image if hasattr(emoji, 'image') else None,
                    style=disnake.ButtonStyle.blurple,
                    custom_id=f"send_select_desc_format:{mode}:medium:{product_id}:{channel_id}"
                ),
                disnake.ui.Button(
                    label="Normal",
                    emoji=emoji.image if hasattr(emoji, 'image') else None,
                    style=disnake.ButtonStyle.green,
                    custom_id=f"send_select_desc_format:{mode}:normal:{product_id}:{channel_id}"
                )
            ),
            **container_kwargs
        )

    def _build_banner_gallery(self, banner_url: str, size: str) -> tuple[disnake.ui.MediaGallery | None, list[disnake.File]]:
        """Constrói MediaGallery com banner processado. Retorna None se houver erro."""
        if not banner_url or not self._is_valid_image_url(banner_url):
            return None, []
        
        try:
            resp = requests.get(banner_url, timeout=10)
            resp.raise_for_status()
            
            # Verificar content-type
            content_type = resp.headers.get('content-type', '').lower()
            if 'image' not in content_type:
                return None, []
            
            buf_in = BytesIO(resp.content)
            im = Image.open(buf_in)
            
            # Validar que é uma imagem válida
            im.verify()
            im = Image.open(buf_in)  # Reabrir após verify
            
            w, h = im.size
            filename = "banner.png"
            target_w = None
            if size == "small":
                target_w = 320
                filename = "banner_small.png"
            elif size == "medium":
                filename = "banner_medium.png"
                if w > 512:
                    target_w = 512
                elif w > 320:
                    target_w = 400
                else:
                    target_w = None
            else:
                filename = "banner.png"

            if target_w is not None and w > target_w:
                new_h = int(h * (target_w / w))
                im = im.resize((target_w, new_h), Image.LANCZOS)

            out = BytesIO()
            im.save(out, format="PNG")
            out.seek(0)
            file = disnake.File(out, filename=filename)
            gallery = disnake.ui.MediaGallery(
                disnake.MediaGalleryItem(media=f"attachment://{filename}", description="Banner")
            )
            return gallery, [file]
        except requests.exceptions.HTTPError as e:
            # Se for 404 (imagem não encontrada), apenas retornar None silenciosamente
            if e.response and e.response.status_code == 404:
                return None, []
            # Para outros erros HTTP, logar mas não quebrar
            print(f"Erro HTTP ao processar banner {banner_url}: {e.response.status_code if e.response else 'Unknown'}")
            return None, []
        except Exception as e:
            # Outros erros (timeout, conexão, etc) - logar mas não quebrar
            # Não logar erros comuns como 404 para não poluir o console
            error_msg = str(e).lower()
            if "404" not in error_msg and "not found" not in error_msg:
                print(f"Erro ao processar banner {banner_url}: {e}")
            return None, []

    async def _publish_storefront(self, inter: disnake.MessageInteraction, product_id: str, channel_id: int) -> None:
        """Publica o único layout público do R28 e registra sua mensagem."""
        if not inter.response.is_done():
            await inter.response.defer()

        products = db.get_document("loja_products") or {}
        product = products.get(str(product_id))
        if not product:
            await inter.edit_original_message(content=f"{emoji.wrong} Produto não encontrado.", components=[])
            return

        channel = inter.guild.get_channel(int(channel_id)) if inter.guild else None
        if channel is None and self.bot:
            try:
                channel = await self.bot.fetch_channel(int(channel_id))
            except Exception as exc:
                print(f"[VITRINE] Canal {channel_id} não pôde ser consultado: {type(exc).__name__}: {exc}")
        if channel is None or not hasattr(channel, "send"):
            await inter.edit_original_message(content=f"{emoji.wrong} Canal não encontrado ou incompatível.", components=[])
            return

        me = inter.guild.me if inter.guild else None
        if me and hasattr(channel, "permissions_for"):
            permissions = channel.permissions_for(me)
            missing = []
            if not permissions.view_channel:
                missing.append("Ver canal")
            if not permissions.send_messages:
                missing.append("Enviar mensagens")
            if not permissions.embed_links:
                missing.append("Inserir links")
            if missing:
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Faltam permissões no canal: {', '.join(missing)}.",
                    components=[],
                )
                return

        def render(safe_emojis: bool = False):
            return self._build_container(
                product,
                image_inside=True,
                product_id=str(product_id),
                formatted_desc=True,
                force_emoji_cart=safe_emojis,
            )

        try:
            try:
                published = await channel.send(
                    components=render(False),
                    flags=disnake.MessageFlags(is_components_v2=True),
                )
            except disnake.HTTPException as exc:
                if exc.code != 50035:
                    raise
                print(f"[VITRINE] Emoji inválido ao publicar {product_id}; usando fallback Unicode")
                published = await channel.send(
                    components=render(True),
                    flags=disnake.MessageFlags(is_components_v2=True),
                )
        except Exception as exc:
            print(f"[VITRINE] Falha ao publicar produto {product_id}: {type(exc).__name__}: {exc}")
            await inter.edit_original_message(
                content=f"{emoji.wrong} Não consegui publicar a vitrine. Verifique as permissões e os logs.",
                components=[],
            )
            return

        record = {
            "message_id": published.id,
            "channel_id": channel.id,
            "guild_id": inter.guild.id,
            "mode": PUBLIC_LAYOUT_MODE,
            "layout_version": 28,
            "formatted_desc": True,
            "image_size": "automatic",
            "created_at": int(disnake.utils.utcnow().timestamp()),
        }
        try:
            latest = db.get_document("loja_products") or {}
            current = latest.get(str(product_id))
            if not current:
                raise RuntimeError("produto removido durante a publicação")
            current.setdefault("messages", []).append(record)
            latest[str(product_id)] = current
            db.save_document("loja_products", latest)
        except Exception as exc:
            print(f"[VITRINE] Publicada, mas o registro falhou para {product_id}: {type(exc).__name__}: {exc}")
            try:
                await published.delete()
            except Exception:
                pass
            await inter.edit_original_message(
                content=f"{emoji.wrong} Não consegui salvar a publicação. Nenhum produto foi deixado sem registro.",
                components=[],
            )
            return

        result = disnake.ui.Container(
            disnake.ui.TextDisplay(f"## {emoji.correct} Vitrine publicada"),
            disnake.ui.Separator(),
            disnake.ui.TextDisplay(
                f"**Canal:** {channel.mention}\n"
                f"**Layout:** Valtrex · banner dentro do cartão\n"
                f"**Mensagem:** `{published.id}`\n"
                "-# A entrega automática aparece somente nos produtos configurados como automáticos."
            ),
        )
        await inter.edit_original_message(
            content=None,
            embed=None,
            components=[result],
            flags=disnake.MessageFlags(is_components_v2=True),
        )

    @commands.Cog.listener("on_button_click")
    async def on_button_click(self, inter: disnake.MessageInteraction):
        custom_id = inter.component.custom_id

        # Uma etapa antiga de publicação pode continuar aberta por alguns
        # minutos após o deploy. Qualquer botão dessas telas converge para o
        # layout único, sem recriar o embed Legacy.
        stale_publish_prefixes = (
            "send_select_size:",
            "send_select_desc_format:",
            "send_mode_legacy:",
            "send_mode_container_outside:",
            "send_mode_container_inside:",
        )
        if custom_id.startswith(stale_publish_prefixes):
            parts = custom_id.split(":")
            product_id = parts[-2] if len(parts) >= 3 else ""
            channel_raw = parts[-1] if len(parts) >= 2 else ""
            if product_id and channel_raw.isdigit():
                await inter.response.defer()
                await self._publish_storefront(inter, product_id, int(channel_raw))
            else:
                await inter.response.send_message("Esta tela antiga expirou. Abra Publicar produto novamente.", ephemeral=True)
            return
        
        # Handler para publicar produto (entrada principal)
        if custom_id.startswith("Loja_PublicarProduto:"):
            product_id = custom_id.split(":", 1)[1]
            
            # Mostrar seletor de canal primeiro
            await inter.response.defer(ephemeral=True)
            container = self._build_channel_selector(product_id, inter.guild)
            await inter.followup.send(
                components=[container],
                ephemeral=True,
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return
        
        # Handler para seleção de tamanho após modo
        if custom_id.startswith("send_select_size:"):
            parts = custom_id.split(":")
            mode = parts[1]
            product_id = parts[2]
            channel_id = parts[3]
            await inter.response.defer()
            # Se não for container, pular etapa de tamanho
            if mode == "legacy":
                colors = db.get_document("custom_colors")
                primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
                container_kwargs = {}
                if primary_color_hex:
                    container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
                container = disnake.ui.Container(
                    disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Formatação da Descrição**"),
                    disnake.ui.Separator(),
                    disnake.ui.TextDisplay(
                        "**Descrição Formatada**\n"
                        "-# Exibe a descrição completa com todas as quebras de linha\n"
                        "**Descrição Normal**\n"
                        "-# Segue o padrão do Discord (texto corrido)"
                    ),
                    disnake.ui.ActionRow(
                        disnake.ui.Button(
                            label="Formatada",
                            emoji=emoji.correct,
                            style=disnake.ButtonStyle.green,
                            custom_id=f"send_mode_{mode}:formatted:normal:{product_id}:{channel_id}"
                        ),
                        disnake.ui.Button(
                            label="Normal",
                            emoji=emoji.information,
                            style=disnake.ButtonStyle.grey,
                            custom_id=f"send_mode_{mode}:normal:normal:{product_id}:{channel_id}"
                        )
                    ),
                    **container_kwargs
                )
                await inter.edit_original_message(
                    components=[container],
                    flags=disnake.MessageFlags(is_components_v2=True)
                )
                return

            # Para container: só mostrar etapa de tamanho se houver banner
            products = db.get_document("loja_products")
            product = products.get(product_id)
            banner_url = product.get("info", {}).get("banner") if product else None
            if not banner_url:
                # Ir direto para formatação com tamanho normal
                colors = db.get_document("custom_colors")
                primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
                container_kwargs = {}
                if primary_color_hex:
                    container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
                container = disnake.ui.Container(
                    disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Formatação da Descrição**"),
                    disnake.ui.Separator(),
                    disnake.ui.TextDisplay(
                        "**Descrição Formatada**\n"
                        "-# Exibe a descrição completa com todas as quebras de linha\n"
                        "**Descrição Normal**\n"
                        "-# Segue o padrão do Discord (texto corrido)"
                    ),
                    disnake.ui.ActionRow(
                        disnake.ui.Button(
                            label="Formatada",
                            emoji=emoji.correct,
                            style=disnake.ButtonStyle.green,
                            custom_id=f"send_mode_{mode}:formatted:normal:{product_id}:{channel_id}"
                        ),
                        disnake.ui.Button(
                            label="Normal",
                            emoji=emoji.information,
                            style=disnake.ButtonStyle.grey,
                            custom_id=f"send_mode_{mode}:normal:normal:{product_id}:{channel_id}"
                        )
                    ),
                    **container_kwargs
                )
                await inter.edit_original_message(
                    components=[container],
                    flags=disnake.MessageFlags(is_components_v2=True)
                )
                return

            # Banner existe: mostrar seletor de tamanho
            container = self._build_size_selector(product_id, channel_id, mode)
            await inter.edit_original_message(
                components=[container],
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return

        # Handler para seleção de formatação de descrição
        if custom_id.startswith("send_select_desc_format:"):
            parts = custom_id.split(":")
            mode = parts[1]  # legacy, container_outside, container_inside
            # Suporta chamadas com ou sem parâmetro de tamanho
            if len(parts) >= 5:
                size = parts[2]  # small, medium, normal
                product_id = parts[3]
                channel_id = int(parts[4]) if len(parts) > 4 else None
            else:
                size = "normal"
                product_id = parts[2]
                channel_id = int(parts[3]) if len(parts) > 3 else None
            
            # Mostrar seletor de formatação
            colors = db.get_document("custom_colors")
            primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
            container_kwargs = {}
            if primary_color_hex:
                container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
            
            await inter.response.defer()
            container = disnake.ui.Container(
                disnake.ui.TextDisplay(f"# {emoji.s0}{emoji.s1}{emoji.s2}{emoji.s3}{emoji.s4}{emoji.s5}{emoji.s6}{emoji.s7}{emoji.s8}\n-# Publicar Produto > **Formatação da Descrição**"),
                disnake.ui.Separator(),
                disnake.ui.TextDisplay(
                    "**Descrição Formatada**\n"
                    "-# Exibe a descrição completa com todas as quebras de linha\n"
                    "**Descrição Normal**\n"
                    "-# Segue o padrão do Discord (texto corrido)"
                ),
                disnake.ui.ActionRow(
                    disnake.ui.Button(
                        label="Formatada",
                        emoji=emoji.correct,
                        style=disnake.ButtonStyle.green,
                        custom_id=f"send_mode_{mode}:formatted:{size}:{product_id}:{channel_id}"
                    ),
                    disnake.ui.Button(
                        label="Normal",
                        emoji=emoji.information,
                        style=disnake.ButtonStyle.grey,
                        custom_id=f"send_mode_{mode}:normal:{size}:{product_id}:{channel_id}"
                    )
                ),
                **container_kwargs
            )
            await inter.edit_original_message(
                components=[container],
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return
        
        # Handler para modo Legacy
        if custom_id.startswith("send_mode_legacy:"):
            parts = custom_id.split(":")
            desc_format = parts[1]  # formatted ou normal
            size = parts[2]
            product_id = parts[3]
            channel_id = int(parts[4]) if len(parts) > 4 else None
            formatted_desc = (desc_format == "formatted")
            
            # Carregar produto
            products = db.get_document("loja_products")
            product = products.get(product_id)
            
            if not product:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Produto não encontrado!",
                    components=[]
                )
                return
            
            # Obter canal
            channel = inter.guild.get_channel(channel_id) if channel_id else inter.channel
            if not channel:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Canal não encontrado!",
                    components=[]
                )
                return
            
            # Enviar no modo Legacy
            await inter.response.defer()
            embed = self._build_legacy_embed(product, inter.guild, formatted_desc=formatted_desc)
            components = self._create_buy_button(product_id)
            
            try:
                msg = await channel.send(embed=embed, components=components)
            except disnake.HTTPException as e:
                # Se o erro for relacionado a emoji inválido, tentar novamente com emoji.cart
                if e.code == 50035 and "emoji" in str(e).lower():
                    # Recriar botões com emoji.cart como fallback
                    products = db.get_document("loja_products")
                    product = products.get(product_id)
                    info = product.get("info", {}) if product else {}
                    button_config = info.get("buy_button", {})
                    button_label = storefront_button_label(button_config.get("label"), len((product or {}).get("campos") or {}), button_config.get("customized") is True)
                    
                    buttons = [
                        disnake.ui.Button(
                            label=button_label,
                            emoji="🛒",
                            style=disnake.ButtonStyle.grey,
                            custom_id=f"buy_product:{product_id}"
                        )
                    ]
                    
                    # Adicionar botão de dúvidas se estiver habilitado
                    doubt_config = db.get_document("loja_doubt_button")
                    if doubt_config.get("enabled") and doubt_config.get("channel_id"):
                        buttons.append(
                            disnake.ui.Button(
                                label=doubt_config.get("button_label", "Dúvidas"),
                                emoji="❓",
                                style=disnake.ButtonStyle.secondary,
                                custom_id="product_doubt_button"
                            )
                        )
                    
                    components = [disnake.ui.ActionRow(*buttons)]
                    msg = await channel.send(embed=embed, components=components)
                else:
                    raise
            
            # Salvar mensagem enviada
            messages = product.get("messages", [])
            messages.append({
                "message_id": msg.id,
                "channel_id": channel.id,
                "guild_id": inter.guild.id,
                "mode": "legacy",
                "formatted_desc": formatted_desc,
                "image_size": size,
                "created_at": int(disnake.utils.utcnow().timestamp())
            })
            
            products[product_id]["messages"] = messages
            db.save_document("loja_products", products)
            
            # Confirmar envio
            colors = db.get_document("custom_colors")
            primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
            container_kwargs = {}
            if primary_color_hex:
                container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
            
            container = disnake.ui.Container(
                disnake.ui.TextDisplay(f"# {emoji.correct}\n-# **Produto Publicado com Sucesso!**"),
                disnake.ui.Separator(),
                disnake.ui.TextDisplay(
                    f"**Modo:** Legacy\n"
                    f"**Canal:** {channel.mention}\n"
                    f"**ID da Mensagem:** `{msg.id}`"
                ),
                **container_kwargs
            )
            
            await inter.edit_original_message(
                components=[container],
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return
        
        # Handler para modo Container (Imagem Fora)
        if custom_id.startswith("send_mode_container_outside:"):
            parts = custom_id.split(":")
            desc_format = parts[1]  # formatted ou normal
            size = parts[2]
            product_id = parts[3]
            channel_id = int(parts[4]) if len(parts) > 4 else None
            formatted_desc = (desc_format == "formatted")
            
            # Carregar produto
            products = db.get_document("loja_products")
            product = products.get(product_id)
            
            if not product:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Produto não encontrado!",
                    components=[]
                )
                return
            
            # Obter canal
            channel = inter.guild.get_channel(channel_id) if channel_id else inter.channel
            if not channel:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Canal não encontrado!",
                    components=[]
                )
                return
            
            # Enviar no modo Container (imagem fora)
            await inter.response.defer()
            banner_url = product.get("info", {}).get("banner")
            gallery = None
            files = []
            if banner_url:
                gallery, files = self._build_banner_gallery(banner_url, size)
            wrap_len = None
            if formatted_desc:
                if size == "small":
                    wrap_len = 47
                elif size == "medium":
                    wrap_len = 64
                else:
                    wrap_len = 82
            container_components = self._build_container(product, image_inside=False, product_id=product_id, formatted_desc=formatted_desc, banner_gallery=gallery, wrap_len=wrap_len)
            
            try:
                msg = await channel.send(
                    components=container_components,
                    files=files,
                    flags=disnake.MessageFlags(is_components_v2=True)
                )
            except disnake.HTTPException as e:
                # Se o erro for relacionado a emoji inválido, tentar novamente com emoji.cart
                if e.code == 50035 and "emoji" in str(e).lower():
                    # Reconstruir container com emoji.cart como fallback
                    info = product.get("info", {})
                    button_config = info.get("buy_button", {})
                    button_label = button_config.get("label", "Comprar")
                    
                    # Reconstruir container com emoji seguro
                    container_components = self._build_container(
                        product, 
                        image_inside=False, 
                        product_id=product_id, 
                        formatted_desc=formatted_desc, 
                        banner_gallery=gallery, 
                        wrap_len=wrap_len,
                        force_emoji_cart=True
                    )
                    msg = await channel.send(
                        components=container_components,
                        files=files,
                        flags=disnake.MessageFlags(is_components_v2=True)
                    )
                else:
                    raise
            
            # Salvar mensagem enviada
            messages = product.get("messages", [])
            messages.append({
                "message_id": msg.id,
                "channel_id": channel.id,
                "guild_id": inter.guild.id,
                "mode": "container_outside",
                "formatted_desc": formatted_desc,
                "image_size": size,
                "created_at": int(disnake.utils.utcnow().timestamp())
            })
            
            products[product_id]["messages"] = messages
            db.save_document("loja_products", products)
            
            # Confirmar envio
            colors = db.get_document("custom_colors")
            primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
            container_kwargs = {}
            if primary_color_hex:
                container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
            
            desc_format_text = "Formatada" if formatted_desc else "Normal"
            container = disnake.ui.Container(
                disnake.ui.TextDisplay(f"# {emoji.correct}\n-# **Produto Publicado com Sucesso!**"),
                disnake.ui.Separator(),
                disnake.ui.TextDisplay(
                    f"**Modo:** Container (Imagem Fora)\n"
                    f"**Descrição:** {desc_format_text}\n"
                    f"**Canal:** {channel.mention}\n"
                    f"**ID da Mensagem:** `{msg.id}`"
                ),
                **container_kwargs
            )
            
            await inter.edit_original_message(
                components=[container],
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return

        # Handler para modo Container (Imagem Dentro)
        if custom_id.startswith("send_mode_container_inside:"):
            parts = custom_id.split(":")
            desc_format = parts[1]  # formatted ou normal
            size = parts[2]
            product_id = parts[3]
            channel_id = int(parts[4]) if len(parts) > 4 else None
            formatted_desc = (desc_format == "formatted")
            
            # Carregar produto
            products = db.get_document("loja_products")
            product = products.get(product_id)
            
            if not product:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Produto não encontrado!",
                    components=[]
                )
                return
            
            # Obter canal
            channel = inter.guild.get_channel(channel_id) if channel_id else inter.channel
            if not channel:
                await inter.response.defer()
                await inter.edit_original_message(
                    content=f"{emoji.wrong} Canal não encontrado!",
                    components=[]
                )
                return
            
            # Enviar no modo Container (imagem dentro)
            await inter.response.defer()
            banner_url = product.get("info", {}).get("banner")
            gallery = None
            files = []
            if banner_url:
                gallery, files = self._build_banner_gallery(banner_url, size)
            wrap_len = None
            if formatted_desc:
                if size == "small":
                    wrap_len = 47
                elif size == "medium":
                    wrap_len = 64
                else:
                    wrap_len = 82
            container_components = self._build_container(product, image_inside=True, product_id=product_id, formatted_desc=formatted_desc, banner_gallery=gallery, wrap_len=wrap_len)
            
            try:
                msg = await channel.send(
                    components=container_components,
                    files=files,
                    flags=disnake.MessageFlags(is_components_v2=True)
                )
            except disnake.HTTPException as e:
                # Se o erro for relacionado a emoji inválido, tentar novamente com emoji.cart
                if e.code == 50035 and "emoji" in str(e).lower():
                    # Reconstruir container com emoji.cart como fallback
                    info = product.get("info", {})
                    button_config = info.get("buy_button", {})
                    button_label = button_config.get("label", "Comprar")
                    
                    # Reconstruir container com emoji seguro
                    container_components = self._build_container(
                        product, 
                        image_inside=True, 
                        product_id=product_id, 
                        formatted_desc=formatted_desc, 
                        banner_gallery=gallery, 
                        wrap_len=wrap_len,
                        force_emoji_cart=True
                    )
                    msg = await channel.send(
                        components=container_components,
                        files=files,
                        flags=disnake.MessageFlags(is_components_v2=True)
                    )
                else:
                    raise
            
            # Salvar mensagem enviada
            messages = product.get("messages", [])
            messages.append({
                "message_id": msg.id,
                "channel_id": channel.id,
                "guild_id": inter.guild.id,
                "mode": "container_inside",
                "formatted_desc": formatted_desc,
                "image_size": size,
                "created_at": int(disnake.utils.utcnow().timestamp())
            })
            
            products[product_id]["messages"] = messages
            db.save_document("loja_products", products)
            
            # Confirmar envio
            colors = db.get_document("custom_colors")
            primary_color_hex = colors.get("primary") if isinstance(colors, dict) else None
            container_kwargs = {}
            if primary_color_hex:
                container_kwargs["accent_colour"] = disnake.Colour(int(primary_color_hex.replace("#", ""), 16))
            
            desc_format_text = "Formatada" if formatted_desc else "Normal"
            container = disnake.ui.Container(
                disnake.ui.TextDisplay(f"# {emoji.correct}\n-# **Produto Publicado com Sucesso!**"),
                disnake.ui.Separator(),
                disnake.ui.TextDisplay(
                    f"**Modo:** Container (Imagem Dentro)\n"
                    f"**Descrição:** {desc_format_text}\n"
                    f"**Canal:** {channel.mention}\n"
                    f"**ID da Mensagem:** `{msg.id}`"
                ),
                **container_kwargs
            )
            
            await inter.edit_original_message(
                components=[container],
                flags=disnake.MessageFlags(is_components_v2=True)
            )
            return
    
    @commands.Cog.listener("on_dropdown")
    async def on_dropdown(self, inter: disnake.MessageInteraction):
        custom_id = inter.component.custom_id
        
        # Handler para seleção de canal
        if custom_id.startswith("select_channel:"):
            product_id = custom_id.split(":", 1)[1]
            # ChannelSelect retorna IDs diretamente, não objetos
            channel_id = int(inter.values[0]) if inter.values else None
            
            if not channel_id:
                await inter.response.send_message(
                    f"{emoji.wrong} Selecione um canal válido!",
                    ephemeral=True
                )
                return
            
            # R28: existe um único layout público. Depois de escolher o canal,
            # publica direto, sem telas de Legacy/banner dentro/banner fora.
            await inter.response.defer()
            await self._publish_storefront(inter, product_id, channel_id)
            return
        
        # Handler para seleção de modo (novo select menu)
        if custom_id.startswith("send_mode_select:"):
            parts = custom_id.split(":")
            product_id = parts[1]
            channel_id = parts[2]
            
            # Obter modo selecionado
            if not inter.values:
                await inter.response.send_message(
                    f"{emoji.wrong} Selecione um modo válido!",
                    ephemeral=True
                )
                return
            
            # Compatibilidade com uma tela R27 que já estivesse aberta durante
            # a atualização: qualquer escolha publica o layout único atual.
            await inter.response.defer()
            await self._publish_storefront(inter, product_id, int(channel_id))
            return


def setup(bot: commands.Bot):
    bot.add_cog(SendProduct(bot))
