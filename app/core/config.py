from __future__ import annotations

import os

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _split_csv(value: str) -> list[str]:
    return [item.strip() for item in (value or '').split(',') if item.strip()]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file='.env', env_prefix='APP_', extra='ignore')

    app_name: str = '测量软件测试平台'
    app_version: str = '0.4.0'
    database_compare_root: str = 'uploads/database_compare'
    database_pool_size: int = Field(default=5, ge=1, le=100)
    database_max_overflow: int = Field(default=5, ge=0, le=100)
    database_pool_timeout: int = Field(default=10, ge=1, le=120)
    background_jobs_enabled: bool = True
    database_compare_worker_enabled: bool = True
    database_compare_max_file_mb: int = Field(default=256, ge=1, le=2048)
    database_compare_max_group_mb: int = Field(default=512, ge=1, le=4096)
    database_compare_timeout_seconds: int = Field(default=1800, ge=10)
    env: str = Field(default_factory=lambda: os.getenv('APP_ENV', os.getenv('ENV', 'dev')))
    database_url: str = Field(default_factory=lambda: os.getenv('APP_DATABASE_URL', os.getenv('DATABASE_URL', 'sqlite:///./app_auto.db')))
    secret_key: str = Field(default_factory=lambda: os.getenv('APP_SECRET_KEY', os.getenv('SECRET_KEY', 'change_me_in_production')), min_length=16)
    algorithm: str = Field(default_factory=lambda: os.getenv('APP_ALGORITHM', os.getenv('ALGORITHM', 'HS256')))
    access_token_expire_minutes: int = Field(default_factory=lambda: int(os.getenv('APP_ACCESS_TOKEN_EXPIRE_MINUTES', os.getenv('ACCESS_TOKEN_EXPIRE_MINUTES', '720'))))
    wecom_webhook_url: str = Field(default_factory=lambda: os.getenv('APP_WECOM_WEBHOOK_URL', os.getenv('WECHAT_WEBHOOK_URL', '')))
    scheduler_timezone: str = Field(default_factory=lambda: os.getenv('APP_SCHEDULER_TIMEZONE', os.getenv('SCHEDULER_TIMEZONE', 'Asia/Shanghai')))
    # 平台对外访问地址（企业微信消息里的「打开清单」链接用），为空则消息不带链接
    public_base_url: str = Field(default_factory=lambda: os.getenv('APP_PUBLIC_BASE_URL', ''))

    # 平台读 Jenkins 构建记录（待验证清单的 SVN 提交人）用的只读账号与 API Token；不配时借用管理员绑定的 Jenkins 账号
    jenkins_read_user: str = Field(default_factory=lambda: os.getenv('APP_JENKINS_READ_USER', ''))
    jenkins_read_token: str = Field(default_factory=lambda: os.getenv('APP_JENKINS_READ_TOKEN', ''))

    # 新包待验证清单：Jenkins 构建报告到达后自动生成
    build_verify_enabled: bool = Field(default_factory=lambda: os.getenv('APP_BUILD_VERIFY_ENABLED', 'true').lower() in ('1', 'true', 'yes'))
    build_verify_wecom_enabled: bool = Field(default_factory=lambda: os.getenv('APP_BUILD_VERIFY_WECOM_ENABLED', 'true').lower() in ('1', 'true', 'yes'))
    # 无编号日志条目与已有条目的相似度：≥ merge 自动归并（可拆开），≥ hint 只提示可能重复
    build_verify_merge_threshold: float = Field(default_factory=lambda: float(os.getenv('APP_BUILD_VERIFY_MERGE_THRESHOLD', '0.8')))
    build_verify_hint_threshold: float = Field(default_factory=lambda: float(os.getenv('APP_BUILD_VERIFY_HINT_THRESHOLD', '0.6')))

    # QA Learn 内容复核：平台后端经 HTTPS 调用 QA Learn 的复核接口。两项都配置后「内容复核」才可用；
    # 密钥只放在服务器环境变量里，不下发到浏览器或 App。
    qa_learn_review_url: str = Field(default_factory=lambda: os.getenv('APP_QA_LEARN_REVIEW_URL', ''))
    # 每日文章接口。不填时由复核地址推出，二者只有最后一段不同。
    qa_learn_reader_url: str = Field(default_factory=lambda: os.getenv('APP_QA_LEARN_READER_URL', ''))
    qa_learn_api_key: str = Field(default_factory=lambda: os.getenv('APP_QA_LEARN_API_KEY', ''))

    # 苹果推送（APNs）：iPhone 的每日文章提醒。密钥文件和编号都配置后才会推送，密钥不要放进仓库。
    apns_key_file: str = Field(default_factory=lambda: os.getenv('APP_APNS_KEY_FILE', ''))
    apns_key_id: str = Field(default_factory=lambda: os.getenv('APP_APNS_KEY_ID', ''))
    apns_team_id: str = 'QG29823A84'
    apns_topic: str = 'site.geonest.qalearn'

    # Zentao API direct integration
    # Used to encrypt/decrypt per-user Zentao passwords stored in user_zentao_bindings.
    # Must be a URL-safe base64-encoded 32-byte key (Fernet key).
    # Generate with: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    # If not set, a deterministic fallback derived from secret_key is used (development only).
    zentao_binding_secret: str = Field(default_factory=lambda: os.getenv('APP_ZENTAO_BINDING_SECRET', os.getenv('ZENTAO_BINDING_SECRET', '')))

    # Jenkins 集成：用户用各自的 Jenkins 账号 + API Token 触发自动化测试 Job。
    # base_url / view 仅用于前端预填默认值；凭据按用户加密存储在 user_jenkins_bindings。
    jenkins_default_base_url: str = Field(default_factory=lambda: os.getenv('APP_JENKINS_BASE_URL', os.getenv('JENKINS_BASE_URL', 'http://192.168.2.229:8080')))
    jenkins_default_view: str = Field(default_factory=lambda: os.getenv('APP_JENKINS_DEFAULT_VIEW', os.getenv('JENKINS_DEFAULT_VIEW', '自动化测试')))

    # Zentao background sync (workbench bug mirror reconciliation)
    zentao_background_sync_enabled: bool = Field(default_factory=lambda: os.getenv('APP_ZENTAO_BACKGROUND_SYNC_ENABLED', os.getenv('ZENTAO_BACKGROUND_SYNC_ENABLED', 'true')).lower() == 'true')
    # Optional product-ID -> system-ID mapping for v2 build creation.
    zentao_build_system_mapping_json: str = ''
    zentao_background_sync_username: str = Field(default_factory=lambda: os.getenv('APP_ZENTAO_BACKGROUND_SYNC_USERNAME', os.getenv('ZENTAO_BACKGROUND_SYNC_USERNAME', '')).strip())
    zentao_workbench_recent_sync_interval_minutes: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_WORKBENCH_RECENT_SYNC_INTERVAL_MINUTES', os.getenv('ZENTAO_WORKBENCH_RECENT_SYNC_INTERVAL_MINUTES', '10'))))
    # On-enter freshness thresholds. If the local mirror has not been touched
    # within this window when a workbench page opens, a lightweight pull is
    # triggered before the page renders. Bug data changes more often than
    # testcase data, so they get separate knobs.
    zentao_workbench_bug_recent_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_WORKBENCH_BUG_RECENT_TTL_SECONDS', os.getenv('ZENTAO_WORKBENCH_BUG_RECENT_TTL_SECONDS', '180'))))
    zentao_workbench_testcase_recent_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_WORKBENCH_TESTCASE_RECENT_TTL_SECONDS', os.getenv('ZENTAO_WORKBENCH_TESTCASE_RECENT_TTL_SECONDS', '300'))))
    zentao_testcase_detail_refresh_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_TESTCASE_DETAIL_REFRESH_TTL_SECONDS', os.getenv('ZENTAO_TESTCASE_DETAIL_REFRESH_TTL_SECONDS', '600'))))
    zentao_nightly_full_sync_hour: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_NIGHTLY_FULL_SYNC_HOUR', os.getenv('ZENTAO_NIGHTLY_FULL_SYNC_HOUR', '2'))))
    zentao_nightly_full_sync_minute: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_NIGHTLY_FULL_SYNC_MINUTE', os.getenv('ZENTAO_NIGHTLY_FULL_SYNC_MINUTE', '20'))))

    # Zentao → n8n AI webhook forwarder
    # Access is gated by the "zentao-ai" tab permission (managed via the admin UI).
    # The webhook URL is where assembled story payloads get POSTed; leaving it empty
    # disables the feature server-side even for permitted users.
    n8n_zentao_ai_webhook_url: str = Field(default_factory=lambda: os.getenv('APP_N8N_ZENTAO_AI_WEBHOOK_URL', os.getenv('N8N_ZENTAO_AI_WEBHOOK_URL', '')))
    n8n_zentao_ai_webhook_token: str = Field(default_factory=lambda: os.getenv('APP_N8N_ZENTAO_AI_WEBHOOK_TOKEN', os.getenv('N8N_ZENTAO_AI_WEBHOOK_TOKEN', '')))
    # Rough AI run duration used by the frontend countdown toast. Seconds. Default 5 min.
    zentao_ai_expected_duration_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_ZENTAO_AI_EXPECTED_DURATION_SECONDS', os.getenv('ZENTAO_AI_EXPECTED_DURATION_SECONDS', '300'))))

    # ── 终端远程查看/操控（scrcpy + ws-scrcpy）────────────────────────────────
    # 总开关：关闭时终端相关接口返回 403，前端隐藏「终端」入口。
    terminal_control_enabled: bool = Field(default_factory=lambda: os.getenv('APP_TERMINAL_CONTROL_ENABLED', os.getenv('TERMINAL_CONTROL_ENABLED', 'false')).lower() == 'true')
    # 服务器上 adb 可执行文件路径；用于扫描在线设备。
    adb_path: str = Field(default_factory=lambda: os.getenv('APP_ADB_PATH', os.getenv('ADB_PATH', 'adb')))
    # 旁路 ws-scrcpy 服务地址（内网），如 ws://127.0.0.1:8000。FastAPI 反代到此。
    ws_scrcpy_url: str = Field(default_factory=lambda: os.getenv('APP_WS_SCRCPY_URL', os.getenv('WS_SCRCPY_URL', '')))
    # ws-scrcpy 播放器 Web UI 的对外可访问地址（前端 iframe 内嵌画面用），
    # 如 http://192.168.2.229:8000 或反代后的 /scrcpy。留空则前端显示「未配置」占位。
    terminal_player_url: str = Field(default_factory=lambda: os.getenv('APP_TERMINAL_PLAYER_URL', os.getenv('TERMINAL_PLAYER_URL', '')))
    # ws-scrcpy 解码器名：broadway(软解,最兼容) / mse(Chrome 硬解,更省CPU) / tinyh264。
    terminal_player_name: str = Field(default_factory=lambda: os.getenv('APP_TERMINAL_PLAYER_NAME', os.getenv('TERMINAL_PLAYER_NAME', 'broadway')))
    # Jenkins / 自动化侧回调 lock/unlock 用的共享密钥（X-Device-Sync-Key）。
    device_sync_api_key: str = Field(default_factory=lambda: os.getenv('APP_DEVICE_SYNC_API_KEY', os.getenv('DEVICE_SYNC_API_KEY', '')))
    # 手动操作锁心跳超时（秒）：超过该时长无心跳自动释放，避免占着不放。
    terminal_manual_lock_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_TERMINAL_MANUAL_LOCK_TTL_SECONDS', os.getenv('TERMINAL_MANUAL_LOCK_TTL_SECONDS', '300'))))
    # 自动化锁兜底超时（秒）：防 Jenkins 异常退出不调 unlock，默认 2 小时。
    terminal_automation_lock_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_TERMINAL_AUTOMATION_LOCK_TTL_SECONDS', os.getenv('TERMINAL_AUTOMATION_LOCK_TTL_SECONDS', '7200'))))
    # 流票据有效期（秒）。
    terminal_stream_ticket_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_TERMINAL_STREAM_TICKET_TTL_SECONDS', os.getenv('TERMINAL_STREAM_TICKET_TTL_SECONDS', '60'))))

    # 学习中心：PPT/Word → PDF 在线预览所用的 LibreOffice 可执行文件。
    # 默认 'soffice'；服务器未安装时自动降级为仅下载（不报错）。
    libreoffice_bin: str = Field(default_factory=lambda: os.getenv('APP_LIBREOFFICE_BIN', os.getenv('LIBREOFFICE_BIN', 'soffice')))
    # 单次转换超时（秒）。
    libreoffice_convert_timeout_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_LIBREOFFICE_CONVERT_TIMEOUT_SECONDS', os.getenv('LIBREOFFICE_CONVERT_TIMEOUT_SECONDS', '120'))))

    # ── 模拟接收机远程控制 ──────────────────────────────────────────────────
    # 笔记本上的 remote_agent 用 X-Simulator-Token 头接入；留空则代理接口返回 503（功能关闭）。
    # 生成示例：python -c "import secrets; print(secrets.token_urlsafe(24))"
    simulator_agent_token: str = Field(default_factory=lambda: os.getenv('APP_SIMULATOR_AGENT_TOKEN', os.getenv('SIMULATOR_AGENT_TOKEN', '')).strip())
    # 操作占用无操作多久自动释放（秒）。
    simulator_claim_ttl_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_SIMULATOR_CLAIM_TTL_SECONDS', os.getenv('SIMULATOR_CLAIM_TTL_SECONDS', '300'))))
    # 代理多久没同步视为离线（秒）。
    simulator_agent_offline_seconds: int = Field(default_factory=lambda: int(os.getenv('APP_SIMULATOR_AGENT_OFFLINE_SECONDS', os.getenv('SIMULATOR_AGENT_OFFLINE_SECONDS', '15'))))

    # ── 码上分享（附件 ↔ 分享码，手机测量大师「码上来」直接导入）─────────────────
    # 应用级密钥，与测量大师 App 使用的司南云 appid / appsecret 相同；任一留空则不能生成分享码，
    # 但凭分享码取文件不需要密钥，仍然可用。
    share_code_app_id: str = Field(default_factory=lambda: os.getenv('APP_SHARE_CODE_APP_ID', '').strip())
    share_code_app_secret: str = Field(default_factory=lambda: os.getenv('APP_SHARE_CODE_APP_SECRET', '').strip())
    share_code_base_url: str = 'https://cloud.sinognss.com'
    share_code_pc_url: str = 'https://f.cloud.sinognss.com'
    share_code_bucket: str = 'com.sinognss.sm.free'
    # 分享码有效期（分钟），App 内为 60；到期后云端文件由本系统清理。
    share_code_expire_minutes: int = Field(default=60, ge=1, le=10080)
    # 单文件上限（MB），App 端上限为 204.8 MB。
    share_code_max_mb: int = Field(default=200, ge=1, le=204)

    # ── 企业微信 AI 机器人 / 第三方只读+轻量写 API ─────────────────────────────
    # 对外开放的机器人 API 用固定密钥头 X-Bot-Api-Key 鉴权（仿照 device_sync_api_key）。
    # 留空则 /api/bot/* 全部返回 503，相当于功能关闭，避免误开放到公网。
    # 生成示例：python -c "import secrets; print(secrets.token_urlsafe(32))"
    bot_api_key: str = Field(default_factory=lambda: os.getenv('APP_BOT_API_KEY', os.getenv('BOT_API_KEY', '')).strip())
    # 机器人写操作（创建反馈、触发推送等）所用的「执行身份」用户名；
    # 需为已存在的管理员账号。留空则自动选用任意一个管理员账号。
    bot_api_username: str = Field(default_factory=lambda: os.getenv('APP_BOT_API_USERNAME', os.getenv('BOT_API_USERNAME', '')).strip())

    # CORS
    cors_allowed_origins_raw: str = Field(default_factory=lambda: os.getenv('APP_CORS_ALLOWED_ORIGINS', os.getenv('CORS_ALLOWED_ORIGINS', '')))

    @property
    def cors_allowed_origins(self) -> list[str]:
        origins = _split_csv(self.cors_allowed_origins_raw)
        if origins:
            return origins
        return ['*']

    @model_validator(mode='after')
    def _validate_secret_key(self):
        if self.env.lower() != 'dev' and self.secret_key == 'change_me_in_production':
            raise ValueError('APP_SECRET_KEY/SECRET_KEY 未配置。生产环境必须设置强密钥。')
        return self

    @property
    def allow_default_admin_seed(self) -> bool:
        return self.env.lower() == 'dev'


settings = Settings()
