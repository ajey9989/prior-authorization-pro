import os
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_db: str = "cms_prior_auth"

    # Neon PostgreSQL (primary structured store). Never sent to the frontend.
    neon_database_url: str = ""
    db_pool_size: int = 5
    db_max_overflow: int = 5
    db_pool_recycle_seconds: int = 300
    
    # Embedding Configuration
    openrouter_api_key: str = ""
    embedding_provider: str = "mock"
    embedding_model: str = "text-embedding-3-small"
    embedding_api_key: str = ""
    embedding_dimensions: int = 1536
    
    # Document Upload Configuration
    max_upload_mb: int = 10
    allowed_document_types: str = "pdf,docx,txt"
    
    # Allow extra fields for LLM keys in future volumes
    llm_provider: str = "openrouter"
    llm_model: str = "openai/gpt-3.5-turbo"
    llm_api_key: str = ""

    # Opt-in API authentication (see app/core/auth.py)
    auth_enabled: str = "false"
    auth_secret: str = ""
    auth_users: str = "[]"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="allow"
    )

settings = Settings()
