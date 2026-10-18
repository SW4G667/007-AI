import os
import re
import unicodedata
import sys
import asyncio
import aiohttp
import json
from .database import load_emojis, save_emojis
from .verify import verify_emojis_batch
from .upload import EmojiAuthError, upload_emoji_async
from .delete import delete_emoji_async


class emojis:
    DB_PATH = "database/emojis/emojis.json"
    ASSETS_PATH = "database/emojis/assets"

    def __init__(self, bot_token: str, app_id: str):
        self.bot_token = bot_token
        self.app_id = app_id
        self.emojis_db = load_emojis()
        self.emoji_upload_disabled = False
        self._ensure_emojis_structure()
        # Recarregar após garantir estrutura
        if not self.emojis_db or len(self.emojis_db) == 0:
            self.emojis_db = load_emojis()

    def get(self, name: str) -> str | None:
        return self.emojis_db.get(name)

    def list(self) -> dict:
        return self.emojis_db

    def save(self):
        save_emojis(self.emojis_db)

    def _ensure_emojis_structure(self):
        """Garante que emojis.json tenha a estrutura correta escaneando assets"""
        if not self.emojis_db or len(self.emojis_db) == 0:
            print("[Emojis] emojis.json vazio, escaneando pasta de assets...")
            
            if not os.path.exists(self.ASSETS_PATH):
                print(f"[Emojis] Pasta de assets não encontrada: {self.ASSETS_PATH}")
                return
            
            # Escanear todos os arquivos na pasta de assets
            emoji_files = {}
            try:
                for filename in os.listdir(self.ASSETS_PATH):
                    if filename.endswith(('.png', '.gif')):
                        # Remover extensão para obter o nome do emoji
                        emoji_name = os.path.splitext(filename)[0]
                        emoji_files[emoji_name] = ""
                
                if emoji_files:
                    self.emojis_db = emoji_files
                    self.save()
                    print(f"[Emojis] Estrutura criada com {len(self.emojis_db)} emojis encontrados em assets")
                else:
                    print("[Emojis] Nenhum arquivo de emoji encontrado em assets")
            except Exception as e:
                print(f"[Emojis] Erro ao escanear assets: {e}")

    def safe_discord_name(self, name: str) -> str:
        normalized = unicodedata.normalize("NFKD", str(name or ""))
        ascii_name = normalized.encode("ascii", "ignore").decode("ascii")
        safe = re.sub(r"[^A-Za-z0-9_]", "_", ascii_name).strip("_")
        safe = re.sub(r"_+", "_", safe)
        if len(safe) < 2:
            safe = f"emoji_{abs(hash(str(name))) % 100000}"
        return safe[:32]

    def validate_name(self, name: str) -> bool:
        return bool(re.fullmatch(r"[A-Za-z0-9_]{2,32}", name or ""))

    async def _list_guild_emojis_async(self, session: aiohttp.ClientSession):
        url = f"https://discord.com/api/v10/applications/{self.app_id}/emojis"
        headers = {"Authorization": f"Bot {self.bot_token}"}
        for attempt in range(5):
            async with session.get(url, headers=headers) as response:
                if response.status == 200:
                    data = await response.json()
                    return data.get("items", [])
                text = await response.text()
                if response.status in (401, 403):
                    raise EmojiAuthError(
                        f"Discord recusou a listagem de Application Emojis ({response.status}) "
                        f"para app {self.app_id}. Detalhe: {(text or '').strip()}"
                    )
                if response.status == 429 or response.status >= 500:
                    try:
                        delay = min(30.0, max(1.0, float(response.headers.get("Retry-After") or 2 ** attempt)))
                    except (TypeError, ValueError):
                        delay = min(30.0, 2 ** attempt)
                    await asyncio.sleep(delay)
                    continue
                raise RuntimeError(f"Listagem de Application Emojis: HTTP {response.status}: {text[:200]}")
        raise RuntimeError("Listagem de Application Emojis indisponível após cinco tentativas")

    def emoji_name_exists(self, name: str, guild_emojis: list) -> bool:
        return any(e["name"] == name for e in guild_emojis)

    def get_emoji_id(self, name: str, guild_emojis: list) -> str | None:
        for emoji in guild_emojis:
            if emoji["name"] == name:
                return emoji["id"]
        return None

    async def validate_or_create_async(
        self, session: aiohttp.ClientSession, name: str, guild_emojis: list
    ) -> tuple[str | None, bool]:
        tag = self.emojis_db.get(name, "")
        create = False

        if not tag:
            create = True
        else:
            match = re.search(r"<a?:\w+:(\d+)>", tag)
            emoji_id = match.group(1) if match else None
            if emoji_id:
                # Verificação rápida inline
                verify_results = await verify_emojis_batch(
                    self.app_id, self.bot_token, [emoji_id]
                )
                if not verify_results.get(emoji_id, False):
                    await delete_emoji_async(session, self.app_id, self.bot_token, emoji_id)
                    create = True
                    self.emojis_db[name] = ""
            else:
                create = True

        if create:
            if not self.validate_name(name):
                return None, False

            if self.emoji_name_exists(name, guild_emojis):
                emoji_id = self.get_emoji_id(name, guild_emojis)
                if emoji_id:
                    await delete_emoji_async(
                        session, self.app_id, self.bot_token, emoji_id
                    )

            gif_path = os.path.join(self.ASSETS_PATH, f"{name}.gif")
            png_path = os.path.join(self.ASSETS_PATH, f"{name}.png")
            path = gif_path if os.path.isfile(gif_path) else png_path

            if not os.path.isfile(path):
                return None, False

            try:
                new_id = await upload_emoji_async(
                    session, name, path, self.app_id, self.bot_token
                )
                new_tag = (
                    f"<a:{name}:{new_id}>"
                    if path.endswith(".gif")
                    else f"<:{name}:{new_id}>"
                )
                self.emojis_db[name] = new_tag
                return new_tag, True
            except EmojiAuthError:
                raise
            except Exception as e:
                print(f"[Error] Failed to create emoji {name}: {e}")
                return None, False
        return tag, False

    def _set_configured_True(self):
        try:
            path = "database/emojis/emojis_data.json"
            data = {
                "configured": "True",
                "lastToken": ""
            }
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=4, ensure_ascii=False)
            print("[Emojis] emojis_data.json atualizado com sucesso")
        except Exception as e:
            print(f"[Emojis] Falha ao atualizar emojis_data.json: {e}")

    def _set_upload_disabled(self, reason: str):
        try:
            path = "database/emojis/emojis_data.json"
            data = {
                "configured": "True",
                "lastToken": "",
                "uploadDisabled": True,
                "reason": str(reason)[:500],
            }
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=4, ensure_ascii=False)
        except Exception as e:
            print(f"[Emojis] Falha ao salvar estado de upload desativado: {e}")

    def _handle_emoji_auth_error(self, error: EmojiAuthError, total: int, progress_callback=None):
        if not self.emoji_upload_disabled:
            self.emoji_upload_disabled = True
            print("[Emojis] Upload de Application Emojis desativado para este token.")
            print(f"[Emojis] Motivo: {error}")
            print("[Emojis] O bot vai continuar online usando emojis salvos ou fallback.")
        self._set_upload_disabled(str(error))
        if progress_callback:
            progress_callback(0, total)
        return 0, total

    async def sync_all_async(self, progress_callback=None):
        total = len(self.emojis_db)

        print(f"[Emojis] Iniciando sincronização de {total} emojis...")

        connector = aiohttp.TCPConnector(limit=50)
        async with aiohttp.ClientSession(connector=connector) as session:
            # ═══════════════════════════════════════════
            # FASE 1: Deletar TODOS os emojis existentes
            # ═══════════════════════════════════════════
            try:
                existing_emojis = await self._list_guild_emojis_async(session)
            except EmojiAuthError as error:
                return self._handle_emoji_auth_error(error, total, progress_callback)
            except Exception as error:
                print(f"[Emojis] Listagem indisponível; sincronização será repetida: {type(error).__name__}: {error}")
                return 0, total
            print(f"[Emojis] {len(existing_emojis)} emojis encontrados no Discord")

            if existing_emojis:
                print(f"[Emojis] Deletando {len(existing_emojis)} emojis existentes...")
                delete_batch_size = 10
                deleted = 0

                for i in range(0, len(existing_emojis), delete_batch_size):
                    batch = existing_emojis[i : i + delete_batch_size]
                    tasks = []
                    for e in batch:
                        task = asyncio.create_task(
                            delete_emoji_async(session, self.app_id, self.bot_token, e["id"])
                        )
                        tasks.append(task)
                        await asyncio.sleep(0.2)
                    await asyncio.gather(*tasks, return_exceptions=True)
                    deleted += len(batch)
                    print(f"[Emojis] Deletados: {deleted}/{len(existing_emojis)}")

                # Aguardar um breve período para a API processar todas as deleções
                await asyncio.sleep(2)
                print(f"[Emojis] ✅ Todos os {len(existing_emojis)} emojis deletados!")

            # ═══════════════════════════════════════════
            # FASE 2: Criar TODOS os novos emojis
            # ═══════════════════════════════════════════
            print(f"[Emojis] Criando {total} emojis novos...")
            names = list(self.emojis_db.keys())
            upload_batch_size = 10
            success = 0

            for i in range(0, len(names), upload_batch_size):
                batch = names[i : i + upload_batch_size]
                tasks = []
                for name in batch:
                    gif_path = os.path.join(self.ASSETS_PATH, f"{name}.gif")
                    png_path = os.path.join(self.ASSETS_PATH, f"{name}.png")
                    path = gif_path if os.path.isfile(gif_path) else png_path

                    if not os.path.isfile(path):
                        print(f"[Emojis] ⚠️ Arquivo não encontrado para '{name}', pulando...")
                        continue

                    task = asyncio.create_task(
                        self._upload_and_save(session, name, path)
                    )
                    tasks.append(task)
                    await asyncio.sleep(0.2)

                results = await asyncio.gather(*tasks, return_exceptions=True)
                auth_error = next(
                    (result for result in results if isinstance(result, EmojiAuthError)),
                    None,
                )
                if auth_error:
                    self.save()
                    return self._handle_emoji_auth_error(auth_error, total, progress_callback)
                for result in results:
                    if isinstance(result, Exception):
                        print(f"[Emojis] Erro: {result}")
                    elif result:
                        success += 1

                if progress_callback:
                    progress_callback(success, total)

                print(f"[Emojis] Upload: {success}/{total}")

        # Salvar todas as mudanças de uma vez
        self.save()

        print(f"[Emojis] ✅ Sincronização concluída: {success}/{total} emojis criados")

        if success == total:
            self._set_configured_True()
            print("[Emojis] Todos os emojis foram sincronizados com sucesso!")
            print("[Emojis] Reiniciando bot...")
            return os.execv(sys.executable, ["python"] + sys.argv)

        return success, total

    async def _upload_and_save(self, session, name, path):
        """Upload um emoji e salvar o tag no database"""
        discord_name = self.safe_discord_name(name)
        if not self.validate_name(discord_name):
            print(f"[Emojis] Nome invalido para '{name}', pulando...")
            return False
        new_id = await upload_emoji_async(session, discord_name, path, self.app_id, self.bot_token)
        new_tag = (
            f"<a:{discord_name}:{new_id}>"
            if path.endswith(".gif")
            else f"<:{discord_name}:{new_id}>"
        )
        self.emojis_db[name] = new_tag
        return True

    def sync_all(self, progress_callback=None):
        """Versão síncrona para compatibilidade"""
        return asyncio.run(self.sync_all_async(progress_callback))

    async def sync_add_missing_async(self, progress_callback=None, on_batch=None):
        """Adiciona apenas emojis que não existem no app/guild, sem deletar nada."""
        total = len(self.emojis_db)
        print(f"[Emojis] Iniciando upload seguro de {total} emojis (apenas ausentes)...")

        connector = aiohttp.TCPConnector(limit=3)
        async with aiohttp.ClientSession(connector=connector) as session:
            # Listar emojis já existentes no app
            try:
                existing_emojis = await self._list_guild_emojis_async(session)
            except EmojiAuthError as error:
                return self._handle_emoji_auth_error(error, total, progress_callback)
            except Exception as error:
                print(f"[Emojis] Listagem indisponível; sincronização será repetida: {type(error).__name__}: {error}")
                return 0, total
            existing_names = {e['name']: e for e in existing_emojis}
            print(f"[Emojis] {len(existing_emojis)} emojis existentes no Discord (serão preservados)")

            # Primeiro os emojis que aparecem nos painéis; cada lote salvo já
            # passa a ser usado pelo bot, mesmo se o restante atingir um limite.
            priority = ("settings", "config", "correct", "wrong", "back", "on", "off",
                        "edit", "member", "plus", "warn", "information", "arrow",
                        "power", "wand", "clock", "role", "chart", "reload", "receipt",
                        "cart", "shield", "dollar", "wallet", "giveaway", "store",
                        "raioverde", "autverde", "checkverde", "green")
            names = sorted(self.emojis_db, key=lambda name: (name not in priority, priority.index(name) if name in priority else 0))
            upload_batch_size = 3
            success = 0

            for i in range(0, len(names), upload_batch_size):
                batch = names[i: i + upload_batch_size]
                tasks = []
                for name in batch:
                    # Se já existe no app, atualizar tag local com id existente
                    discord_name = self.safe_discord_name(name)
                    if discord_name in existing_names:
                        e = existing_names[discord_name]
                        tag = f"<a:{discord_name}:{e['id']}>" if e.get('animated') else f"<:{discord_name}:{e['id']}>"
                        self.emojis_db[name] = tag
                        success += 1
                        continue

                    gif_path = os.path.join(self.ASSETS_PATH, f"{name}.gif")
                    png_path = os.path.join(self.ASSETS_PATH, f"{name}.png")
                    path = gif_path if os.path.isfile(gif_path) else png_path
                    if not os.path.isfile(path) and name == "mão_oi":
                        path = os.path.join(self.ASSETS_PATH, "m#U00e3o_oi.gif")

                    if not os.path.isfile(path):
                        print(f"[Emojis] ⚠️ Arquivo não encontrado para '{name}', pulando...")
                        continue

                    task = asyncio.create_task(self._upload_and_save(session, name, path))
                    tasks.append(task)
                    await asyncio.sleep(0.35)

                results = await asyncio.gather(*tasks, return_exceptions=True)
                auth_error = next(
                    (result for result in results if isinstance(result, EmojiAuthError)),
                    None,
                )
                if auth_error:
                    self.save()
                    if on_batch:
                        on_batch()
                    return self._handle_emoji_auth_error(auth_error, total, progress_callback)
                for result in results:
                    if isinstance(result, Exception):
                        print(f"[Emojis] Erro: {result}")
                    elif result:
                        success += 1

                # Persistir antes de atualizar a classe evita o cache antigo e
                # permite usar os IDs já obtidos durante a sincronização.
                self.save()
                if on_batch:
                    on_batch()
                if progress_callback:
                    progress_callback(success, total)

                print(f"[Emojis] Progresso: {success}/{total}")

        # Salvar alterações locais (somente tags atualizadas)
        self.save()
        print(f"[Emojis] ✅ Upload seguro concluído: {success}/{total} emojis presentes ou criados")
        return success, total

    def sync_add_missing(self, progress_callback=None, on_batch=None):
        return asyncio.run(self.sync_add_missing_async(progress_callback, on_batch))
