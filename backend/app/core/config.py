import os
from pathlib import Path
from typing import Optional
from urllib.parse import quote_plus
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    PROJECT_NAME: str = "HC-Robot Concierge Backend"
    
    # PostgreSQL Configuration (loaded from .env)
    POSTGRES_USER: str = ""
    POSTGRES_PASSWORD: str = ""
    POSTGRES_HOST: str = "localhost"
    POSTGRES_PORT: int = 5432
    POSTGRES_DB: str = "postgres"
    DATABASE_URL: Optional[str] = None
    IS_CLOUD_DB: bool = False

    SUPABASE_URL: Optional[str] = None
    SUPABASE_STORAGE_KEY: Optional[str] = None

    ROSBRIDGE_PORT: int = Field(default=9090, ge=1, le=65535)
    FOXGLOVE_PORT: int = Field(default=8765, ge=1, le=65535)

    @model_validator(mode="after")
    def validate_bridge_ports(self):
        if self.ROSBRIDGE_PORT == self.FOXGLOVE_PORT:
            raise ValueError("ROSBRIDGE_PORT và FOXGLOVE_PORT phải khác nhau.")
        return self
    
    # ChromaDB Configuration
    CHROMA_PERSIST_DIR: str = "./chroma_db"
    OBSIDIAN_VAULT_DIR: str = "./knowledge_vault"


    # LLM Engine Configuration ('gemini' or 'ollama')
    LLM_PROVIDER: str = "groq"
    GEMINI_API_KEY: Optional[str] = None
    GEMINI_API_KEYS: Optional[str] = None
    GEMINI_MODEL: str = "gemini-3.1-flash-lite"

    # Ollama Configuration (Llama / Qwen local)
    # Ollama Configuration (Default for all team members)
    AI_PROVIDER: str = "groq"  # Options: 'ollama' (default local) | 'groq' (cloud fallback/low-spec test)
    OLLAMA_HOST: str = "http://127.0.0.1:11434"
    OLLAMA_MODEL: str = "llama3.2:3b"
    OLLAMA_EMBED_MODEL: Optional[str] = None

    # Groq Cloud AI Configuration (Optional: Only active when configured)
    GROQ_API_KEY: Optional[str] = None
    GROQ_API_KEY_FALLBACK: Optional[str] = None
    GROQ_API_KEYS: Optional[str] = None
    GROQ_MODEL: str = "qwen/qwen3.8-27b"

    # Free Edge TTS: no API key or billing configuration is required.
    TTS_PROVIDER: str = "edge"  # Compatibility field; speech uses fixed female Edge voices only.
    TTS_RATE: str = "+0%"  # Default speech rate: '+0%' (natural), '-10%' (slower), '+10%' (faster)

    # Multi-Endpoint TTS: Microsoft Azure Speech Services (Optional Secondary Fallback for HoaiMy/Jenny Neural)
    AZURE_SPEECH_KEY: Optional[str] = None
    AZURE_SPEECH_REGION: str = "southeastasia"

    # Pipecat Realtime Audio Pipeline Configuration
    ENABLE_PIPECAT: bool = True
    PIPECAT_SAMPLE_RATE: int = 16000

    # STT Streaming VAD Configuration (Wait 1.5s of silence before finalizing speech)
    VAD_SILENCE_MS: int = 2000  # Milliseconds of silence before triggering LLM processing
    WHISPER_MODEL: str = "base"  # Options: 'base', 'tiny', 'small'

    # Pi camera source used by the kiosk snapshot endpoint.
    PI5_CAMERA_STREAM_URL: str = "http://100.93.152.7:8554/stream"

    # Raspberry Pi 5 SSH & hardware verification (read credentials from .env or key file)
    PI5_SSH_HOST: str = "100.93.152.7"
    PI5_SSH_PORT: int = Field(default=22, ge=1, le=65535)
    PI5_SSH_USER: str = "phuc"
    PI5_SSH_KEY_PATH: Optional[str] = None
    PI5_SSH_PASSWORD: Optional[str] = None
    ENABLE_WEB_SSH: bool = True

    # MQTT (Mosquitto) Bridge: Backend <-> Raspberry Pi 5 (QoS 1 commands, QoS 0 sensors, LWT offline)
    # Mặc định Mosquitto chạy trực tiếp trên Pi.
    MQTT_ENABLED: bool = True
    MQTT_BROKER_HOST: str = ""

    @property
    def mqtt_host(self) -> str:
        return self.MQTT_BROKER_HOST.strip() or self.PI5_SSH_HOST

    MQTT_BROKER_PORT: int = 1883
    MQTT_USERNAME: Optional[str] = None
    MQTT_PASSWORD: Optional[str] = None
    MQTT_ROBOT_ID: str = "hc_pi5_01"
    # Exact fleet profile bound to MQTT_ROBOT_ID. Empty keeps WSL navigation.
    PI_NAV_PROFILE: str = ""
    MQTT_TOPIC_PREFIX: str = "hcrobot"
    MQTT_KEEPALIVE: int = 10

    # Cloudinary Video Call Recording Storage Configuration
    CLOUDINARY_CLOUD_NAME: Optional[str] = None
    CLOUDINARY_API_KEY: Optional[str] = None
    CLOUDINARY_API_SECRET: Optional[str] = None
    CLOUDINARY_URL: Optional[str] = None
    CLOUDINARY_FOLDER: str = "hcrobot/call_recordings"

    # Redis Cloud Cache Configuration
    REDIS_URL: Optional[str] = None
    ENABLE_REDIS: bool = True
    REDIS_CACHE_TTL: int = 86400  # Default 24 hours

    # Final deadline for the chat graph. The robot screen announces a wait at 8 seconds.
    CHAT_GRAPH_TIMEOUT_SECONDS: float = 45.0

    model_config = SettingsConfigDict(
        env_file=(".env", "backend/.env"), 
        env_file_encoding="utf-8", 
        extra="ignore"
    )

    @staticmethod
    def _parse_api_keys(*raw_sources: Optional[str]) -> list[str]:
        """Gom và loại bỏ trùng lặp các API key phân cách bằng dấu phẩy/chấm phẩy/xuống dòng."""
        keys: list[str] = []
        for raw in raw_sources:
            if not raw:
                continue
            for part in str(raw).replace(";", ",").replace("\n", ",").split(","):
                cleaned = part.strip()
                if cleaned and cleaned not in keys:
                    keys.append(cleaned)
        return keys

    @property
    def gemini_api_keys(self) -> list[str]:
        """Trả về danh sách Gemini API key đã loại bỏ trùng lặp theo thứ tự ưu tiên."""
        return self._parse_api_keys(self.GEMINI_API_KEY, self.GEMINI_API_KEYS)

    @property
    def is_gemini_active(self) -> bool:
        """Kiểm tra xem Gemini có đang được kích hoạt và có API key hay không."""
        return self.LLM_PROVIDER.lower() == "gemini" and bool(self.gemini_api_keys)

    @property
    def groq_api_keys(self) -> list[str]:
        """Trả về danh sách Groq API key đã loại bỏ trùng lặp theo đúng thứ tự ưu tiên."""
        return self._parse_api_keys(self.GROQ_API_KEY, self.GROQ_API_KEY_FALLBACK, self.GROQ_API_KEYS)

    @property
    def is_groq_active(self) -> bool:
        """Kiểm tra xem Groq Cloud có đang được cấu hình API key hay không."""
        return bool(self.groq_api_keys)

    @property
    def active_llm_model(self) -> str:
        """Trả về tên model đang ưu tiên thực tế (Groq -> Gemini -> Ollama)."""
        if self.groq_api_keys:
            return self.GROQ_MODEL
        if self.is_gemini_active:
            return self.GEMINI_MODEL
        return self.OLLAMA_MODEL

    @property
    def sync_database_url(self) -> str:
        """Returns standard PostgreSQL connection URL (psycopg2) for admin tasks."""
        encoded_password = quote_plus(self.POSTGRES_PASSWORD)
        return f"postgresql://{self.POSTGRES_USER}:{encoded_password}@{self.POSTGRES_HOST}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"

    @property
    def async_database_url(self) -> str:
        """Returns Async PostgreSQL connection URL (asyncpg)."""
        if self.DATABASE_URL:
            return self.DATABASE_URL
        encoded_password = quote_plus(self.POSTGRES_PASSWORD)
        return f"postgresql+asyncpg://{self.POSTGRES_USER}:{encoded_password}@{self.POSTGRES_HOST}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"



    @property
    def resolved_chroma_dir(self) -> str:
        """Trả về đường dẫn tuyệt đối ổn định đến thư mục ChromaDB."""
        path = self.CHROMA_PERSIST_DIR
        if not os.path.isabs(path):
            backend_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            candidate = os.path.join(backend_dir, path.lstrip("./\\"))
            if os.path.exists(candidate) or not os.path.exists(os.path.abspath(path)):
                return os.path.abspath(candidate)
        return os.path.abspath(path)

    @property
    def resolved_obsidian_vault_dir(self) -> str:
        """Trả về đường dẫn tuyệt đối ổn định đến thư mục Obsidian Vault."""
        path = self.OBSIDIAN_VAULT_DIR
        if not os.path.isabs(path):
            backend_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            candidate = os.path.join(backend_dir, path.lstrip("./\\"))
            if os.path.exists(candidate) or not os.path.exists(os.path.abspath(path)):
                return os.path.abspath(candidate)
        return os.path.abspath(path)

settings = Settings()
