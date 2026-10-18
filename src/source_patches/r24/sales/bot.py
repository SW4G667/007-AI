import time
import sys
import json
import traceback
from datetime import datetime, timezone

# Webhook opcional para logs de inicialização.
# Por padrão fica vazio (desativado) - coloque aqui o SEU PRÓPRIO webhook se
# quiser receber esses avisos em algum canal seu.
# O código vazado original tinha um webhook de terceiros embutido aqui, que
# foi removido por segurança (mandava dados do seu bot para outra pessoa).
ERROR_WEBHOOK_URL = ""


def get_bot_info() -> tuple[str, str]:
    """Obtém informações do bot do config.json"""
    try:
        with open("config.json", "r", encoding="utf-8") as f:
            config = json.load(f)
        bot_id = config.get("botID", "N/A")
        bot_discord_id = config.get("bot", {}).get("id", "N/A")
        return bot_id, bot_discord_id
    except:
        return "N/A", "N/A"


def send_startup_log(log_type: str, message: str, details: str = None, color: int = 0x3498db):
    """
    Registra logs de inicialização no console.
    Só envia para um webhook do Discord se ERROR_WEBHOOK_URL estiver configurado
    (com o SEU PRÓPRIO webhook - fica vazio/desativado por padrão).
    """
    bot_id, bot_discord_id = get_bot_info()
    print(f"[STARTUP LOG] Bot: {bot_id} | ID: {bot_discord_id} | {log_type.upper()}: {message}")
    if details:
        print(f"[STARTUP LOG] Detalhes: {details[:1000]}")

    if not ERROR_WEBHOOK_URL:
        return

    try:
        import requests

        icons = {
            "config_error": "🟠",
            "startup_error": "❌",
            "waiting": "⏳",
            "success": "✅",
            "info": "ℹ️",
        }
        icon = icons.get(log_type, "📋")

        embed = {
            "title": f"🤖 Bot: {bot_id} | ID: {bot_discord_id}",
            "description": f"{icon} **{message}**",
            "color": color,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "fields": []
        }

        if details:
            embed["fields"].append({
                "name": "📝 Detalhes",
                "value": f"```{details[:1000]}```",
                "inline": False
            })

        embed["footer"] = {"text": f"Startup Log • {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}"}

        payload = {
            "embeds": [embed],
            "username": f"{bot_id} - Startup Monitor"
        }

        for attempt in range(3):
            try:
                response = requests.post(ERROR_WEBHOOK_URL, json=payload, timeout=10)
                if response.status_code in [200, 204]:
                    return
                if response.status_code == 429:
                    time.sleep(5)
                    continue
            except:
                if attempt < 2:
                    time.sleep(2)

    except Exception as e:
        print(f"[WEBHOOK] Erro ao enviar log: {e}")


# ============================================================
# ETAPA 1 (REMOVIDA): A antiga checagem de "VLAN"/MongoDB foi removida.
# Ela travava a inicialização em loop infinito quando o MongoDB Atlas não
# respondia, e o bot nunca chegava a conectar no Discord. O banco de dados
# deste bot é local (SQLite/JSON - connections/mongo_db.py) e não depende
# de nenhum serviço externo para subir.
# ============================================================

# ============================================================
# ETAPA 2: Importar os módulos
# ============================================================
try:
    from core.create_bot import create_bot as core_create_bot
    from core.change_bio import change_bio as core_change_bio
    from functions.emojis import emojis
    from functions.database import database
    from functions.utils import utils
    from functions.emoji import init_on_startup
    from core.server_protection import apply_server_protection
except Exception as e:
    error_details = traceback.format_exc()
    print(f"[ERRO] Falha ao importar módulos: {e}")
    print(error_details)
    send_startup_log(
        "startup_error",
        "Erro ao importar módulos",
        error_details,
        color=0xe74c3c
    )
    # Mantém o bot rodando mas em estado de erro
    while True:
        print("[ERRO] Bot em estado de erro. Aguardando correção...")
        time.sleep(60)


def is_bot_configured() -> bool:
    """
    Verifica se o bot está configurado corretamente.
    Retorna True se token e server principal estão configurados.
    """
    try:
        config = database.obter("config.json")
        
        # Se saveConfig é True, precisa buscar da API
        if config.get("saveConfig") == True:
            import requests
            headers = {"authorization": config.get('botToken', ''), "content-type": "application/json"}
            url = f"{config.get('apiURL', '')}/api/bot/{config.get('botID', '')}/info"
            
            try:
                response = requests.get(url, headers=headers, timeout=10)
                if response.status_code != 200:
                    print(f"[CONFIG] Erro ao buscar configuração da API. Status: {response.status_code}")
                    return False
                
                info = response.json()
                token = info.get("token")
                server = info.get("server")
            except Exception as e:
                print(f"[CONFIG] Erro de conexão com a API: {e}")
                return False
        else:
            # Usa configuração local
            bot_config = config.get("bot", {})
            token = bot_config.get("token")
            server = bot_config.get("server")
        
        # Verifica se token e server existem e são válidos
        if not token or token == "" or token == "null" or token == "undefined":
            print("[CONFIG] Token do bot não configurado")
            return False
        
        if not server or server == "" or server == "null" or server == "undefined":
            print("[CONFIG] Servidor principal não configurado")
            return False
        
        return True
    
    except Exception as e:
        print(f"[CONFIG] Erro ao verificar configuração: {e}")
        return False


def wait_for_configuration():
    """
    Aguarda até que o bot seja configurado corretamente.
    Verifica a cada 30 segundos.
    """
    print("=" * 60)
    print("[AGUARDANDO CONFIGURAÇÃO]")
    print("O bot ainda não foi configurado pelo usuário.")
    print("Aguardando token e servidor principal serem definidos...")
    print("Verificando a cada 30 segundos...")
    print("=" * 60)
    sys.stdout.flush()
    
    # Envia log para webhook
    send_startup_log(
        "config_error",
        "Aguardando Configuração",
        "O bot ainda não foi configurado pelo usuário.\nAguardando token e servidor principal serem definidos...",
        color=0xe67e22  # Laranja
    )
    
    check_interval = 30  # segundos
    
    while True:
        time.sleep(check_interval)
        print(f"[CONFIG] Verificando configuração...")
        sys.stdout.flush()
        
        if is_bot_configured():
            print("[CONFIG] Bot configurado! Iniciando...")
            sys.stdout.flush()
            send_startup_log(
                "success",
                "Bot Configurado",
                "Token e servidor principal configurados. Iniciando bot...",
                color=0x2ecc71  # Verde
            )
            return
        else:
            print(f"[CONFIG] Ainda não configurado. Próxima verificação em {check_interval}s...")
            sys.stdout.flush()


# ============================================================
# ETAPA 3: Verificar se o bot está configurado
# ============================================================
if not is_bot_configured():
    wait_for_configuration()


# ============================================================
# ETAPA 4: Inicializar o bot
# ============================================================
try:
    bot, token, id = core_create_bot()

    database.initialize_database_if_needed()
    database.verify_and_create_missing_documents()

    # Upload de muitos emojis pode durar minutos. O gateway deve iniciar sem
    # ficar preso nesse trabalho; os painéis usam Unicode até a sincronização.
    import threading
    threading.Thread(target=init_on_startup, args=(token, id), daemon=True, name="emoji-sync").start()

    # Perfil gerenciado: reaplica nome/bio periodicamente caso sejam alterados fora do Manager.
    try:
        import threading
        def _enforce_manager_profile():
            while True:
                try:
                    core_change_bio(force=True)
                except Exception as _profile_error:
                    print(f"[MANAGER PROFILE] {_profile_error}")
                time.sleep(120)
        core_change_bio(force=True)
        threading.Thread(target=_enforce_manager_profile, daemon=True, name="manager-profile").start()
    except Exception as _profile_boot_error:
        print(f"[MANAGER PROFILE] Falha ao iniciar proteção de perfil: {_profile_boot_error}")

    # Aplica proteção de servidor para garantir que funcione apenas no servidor principal
    apply_server_protection(bot)


    ###########################################################

    for _extension in ("modules", "commands", "events", "tasks"):
        try:
            bot.load_extension(_extension)
            print(f"[BOOT] Extensão {_extension} carregada com sucesso")
        except Exception as _ext_error:
            print(f"[BOOT] ERRO ao carregar extensão {_extension}: {_ext_error}")
            traceback.print_exc()

    # Bot filho é exclusivo de um servidor. Comandos sem guild_ids explícito
    # são convertidos para o servidor principal antes do login, evitando que
    # parte do painel fique esperando propagação global do Discord.
    try:
        _server_id = utils.obter_server_principal()
        if _server_id:
            _localized = 0
            for _command in list(getattr(bot, "slash_commands", []) or []):
                if getattr(_command, "guild_ids", None) is None:
                    _command.guild_ids = [_server_id]
                    _localized += 1
            print(f"[SLASH] {_localized} comando(s) global(is) convertido(s) para o servidor {_server_id}")
    except Exception as _local_sync_error:
        print(f"[SLASH] Falha ao localizar comandos no servidor principal: {_local_sync_error}")

    if __name__ == "__main__":
        core_change_bio()
        bot.run(token)
        
except Exception as e:
    error_details = traceback.format_exc()
    print(f"[ERRO FATAL] Erro ao inicializar o bot: {e}")
    print(error_details)
    send_startup_log(
        "startup_error",
        "Erro Fatal na Inicialização",
        error_details,
        color=0xe74c3c  # Vermelho
    )
    # Mantém o bot rodando mas em estado de erro
    while True:
        print("[ERRO] Bot em estado de erro. Aguardando correção...")
        sys.stdout.flush()
        time.sleep(60)
