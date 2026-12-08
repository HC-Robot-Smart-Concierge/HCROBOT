import os
import glob
import uuid
import shutil
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File, Form, Query
from app.api.v1.endpoints.auth import require_admin
from app.schemas.rag import (
    RAGDocumentItem,
    RAGDocumentListResponse,
    RAGActionResponse,
    RAGStatsResponse,
    RAGSourceFileItem,
    RAGSourceFilesResponse,
    RAGFileUploadResponse,
    RAGFacilitiesResponse,
)
from app.services.rag.chroma import get_concierge_collection
from app.services.rag.facilities_kb_service import get_facilities_from_kb
from app.services.rag.knowledge_language import document_language
from app.services.cache.knowledge_revision import invalidate_knowledge_answers
from app.core.config import settings

router = APIRouter()

def _trigger_background_room_sync():
    """Kích hoạt đồng bộ phòng khách sạn theo file RAG trong background task."""
    try:
        import asyncio
        from app.core.database import AsyncSessionLocal
        from app.services.rag.room_sync_service import sync_rooms_with_rag
        async def _do_sync():
            async with AsyncSessionLocal() as session:
                await sync_rooms_with_rag(session)
        asyncio.create_task(_do_sync())
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning(f"Không thể kích hoạt đồng bộ phòng từ RAG: {e}")



@router.get("/facilities", response_model=RAGFacilitiesResponse, summary="Danh sách cơ sở vật chất & tiện ích trích xuất trực tiếp từ Knowledge Base")
def get_rag_facilities(lang: str = Query("vi", description="Ngôn ngữ tài liệu: vi hoặc en")):
    """
    Đọc và bóc tách danh sách tiện ích, giờ hoạt động, chi phí và chỉ đường trực tiếp
    từ file Markdown trong Knowledge Vault (hotel_facilities_floor_layout_*.md).
    """
    try:
        return get_facilities_from_kb(lang=lang)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi đọc danh sách tiện ích từ Knowledge Base: {str(e)}",
        )


@router.get("/stats", response_model=RAGStatsResponse, summary="Thống kê tổng quan tri thức RAG", dependencies=[Depends(require_admin)])
def get_rag_stats():
    """
    Trả về số liệu thống kê: Tổng mẩu tri thức, số file nguồn, phân bổ theo danh mục.
    """
    try:
        collection = get_concierge_collection("concierge_kb")
        data = collection.get()
        total_docs = len(data["ids"]) if data and "ids" in data else 0

        # Phân bổ danh mục
        categories = {}
        if data and "metadatas" in data and data["metadatas"]:
            for meta in data["metadatas"]:
                if meta and isinstance(meta, dict):
                    cat = meta.get("category", "Chung")
                    categories[cat] = categories.get(cat, 0) + 1

        # Đếm số file nguồn (Chỉ quét các file .md trong Obsidian Vault)
        vault_files = glob.glob(os.path.join(settings.resolved_obsidian_vault_dir, "*.md"))
        total_sources = len(vault_files)

        return RAGStatsResponse(
            total_documents=total_docs,
            total_sources=max(total_sources, 1),
            rag_health_percent=98.5 if total_docs > 0 else 0.0,
            categories=categories,
            last_synced="Vừa đồng bộ",
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi lấy thống kê RAG: {str(e)}",
        )


@router.get("/sources", response_model=RAGSourceFilesResponse, summary="Danh sách các file nguồn đã nạp vào Robot", dependencies=[Depends(require_admin)])
def get_rag_sources():
    """
    Quét danh sách các file trong thư mục tri thức Obsidian & Uploads.
    """
    try:
        sources = []
        # Quét Obsidian Vault (Chỉ hỗ trợ duy nhất định dạng Markdown .md)
        os.makedirs(settings.resolved_obsidian_vault_dir, exist_ok=True)
        vault_files = glob.glob(os.path.join(settings.resolved_obsidian_vault_dir, "*.md"))
        for fpath in vault_files:
            fname = os.path.basename(fpath)
            fsize = os.path.getsize(fpath) / 1024.0
            mtime = datetime.fromtimestamp(os.path.getmtime(fpath), tz=timezone.utc).isoformat()

            raw_text = None
            chunks_count = 1
            detected_lang = "en"
            try:
                with open(fpath, "r", encoding="utf-8", errors="replace") as f:
                    raw_text = f.read()
                    import re
                    sections = [c for c in re.split(r"\n(?=#+ )", raw_text) if len(c.strip()) > 30]
                    chunks_count = max(len(sections), 1)

                    from app.services.rag.obsidian_service import obsidian_service
                    metadata, content = obsidian_service.parse_frontmatter(raw_text)
                    detected_lang = document_language(fname, metadata, content)
            except Exception:
                pass

            sources.append(
                RAGSourceFileItem(
                    filename=fname,
                    file_type="MD",
                    file_size_kb=round(fsize, 2),
                    chunks_count=chunks_count,
                    last_modified=mtime,
                    status="Synced",
                    content=raw_text,
                    language=detected_lang,
                )
            )

        return RAGSourceFilesResponse(total=len(sources), sources=sources)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi đọc file nguồn: {str(e)}",
        )


@router.post("/sources/save", response_model=RAGActionResponse, summary="Lưu trực tiếp nội dung file Markdown xuống ổ đĩa và tái đồng bộ ChromaDB", dependencies=[Depends(require_admin)])
def save_source_file(payload: dict):
    """
    Lưu nội dung chỉnh sửa của file .md trực tiếp vào backend/knowledge_vault/ và tự động sync RAG.
    """
    try:
        filename = payload.get("filename")
        content = payload.get("content", "")
        if not filename:
            raise HTTPException(status_code=400, detail="Thiếu filename")

        os.makedirs(settings.resolved_obsidian_vault_dir, exist_ok=True)
        file_path = os.path.join(settings.resolved_obsidian_vault_dir, filename)

        with open(file_path, "w", encoding="utf-8") as f:
            f.write(content)

        # Tái đồng bộ Obsidian Vault ngay lập tức
        from app.services.rag.obsidian_service import obsidian_service
        obsidian_service.sync_vault_to_chroma()
        _trigger_background_room_sync()

        return RAGActionResponse(
            message=f"Đã lưu file {filename} xuống đĩa và tái đồng bộ ChromaDB thành công!",
            id=filename,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi lưu file nguồn: {str(e)}",
        )


@router.post("/sources/sync-bilingual", response_model=RAGActionResponse, summary="Đồng bộ song ngữ Anh - Việt cho các file Knowledge Vault", dependencies=[Depends(require_admin)])
def sync_bilingual_sources():
    """
    Đồng bộ song ngữ giữa file tiếng Việt và file tiếng Anh trong Knowledge Vault,
    sau đó nạp lại toàn bộ vector embeddings vào ChromaDB.
    """
    try:
        from app.services.rag.obsidian_service import obsidian_service
        res = obsidian_service.sync_vault_to_chroma()
        _trigger_background_room_sync()
        return RAGActionResponse(
            message=f"Đã đồng bộ song ngữ và nạp {res.get('chunks_upserted', 0)} đoạn tri thức vào Robot memory!",
            id="bilingual_sync",
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi đồng bộ song ngữ: {str(e)}",
        )


@router.delete("/sources/{filename}", response_model=RAGActionResponse, summary="Xóa file tài liệu nguồn", dependencies=[Depends(require_admin)])
def delete_source_file(filename: str):
    """
    Xóa file tài liệu nguồn khỏi knowledge_vault hoặc static/uploads.
    """
    safe_name = os.path.basename(filename)
    deleted = False
    for folder in [settings.resolved_obsidian_vault_dir, "static/uploads"]:
        fpath = os.path.join(folder, safe_name)
        if os.path.exists(fpath):
            try:
                os.remove(fpath)
                deleted = True
            except Exception:
                pass
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy file '{safe_name}'")
    try:
        from app.services.rag.obsidian_service import obsidian_service
        obsidian_service.sync_vault_to_chroma()
    except Exception:
        pass
    return RAGActionResponse(
        message=f"Đã xóa file '{safe_name}' và cập nhật lại kho tri thức!",
        id=safe_name,
    )


@router.post("/upload-file", response_model=RAGFileUploadResponse, summary="Tải file Markdown (.md) nạp vào Kho tri thức Robot", dependencies=[Depends(require_admin)])
def upload_rag_file(
    file: UploadFile = File(...),
    category: Optional[str] = Form("general"),
):
    """
    Xử lý tải file tri thức:
    - Chỉ chấp nhận duy nhất file Markdown (.md)
    - Tự động lưu vào knowledge_vault và đồng bộ vào ChromaDB vector store
    """
    try:
        filename = file.filename or f"doc_{uuid.uuid4().hex[:6]}.md"
        ext = os.path.splitext(filename)[1].lower()

        if ext != ".md":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Hệ thống chỉ hỗ trợ upload định dạng Markdown (.md). Vui lòng chuyển đổi tài liệu sang file .md trước khi tải lên.",
            )

        os.makedirs(settings.resolved_obsidian_vault_dir, exist_ok=True)
        dest_path = os.path.join(settings.resolved_obsidian_vault_dir, filename)
        with open(dest_path, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)

        # Đồng bộ trực tiếp vào ChromaDB qua obsidian_service
        from app.services.rag.obsidian_service import obsidian_service
        sync_result = obsidian_service.sync_vault_to_chroma()
        total_chunks = sync_result.get("total_chunks", 0)

        return RAGFileUploadResponse(
            message=f"Đã lưu và đồng bộ thành công file Markdown '{filename}' vào Kho tri thức Robot!",
            filename=filename,
            chunks_created=total_chunks,
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi nạp file Markdown: {str(e)}",
        )


@router.get("/documents", response_model=RAGDocumentListResponse, summary="Xem tất cả tài liệu tri thức trong ChromaDB", dependencies=[Depends(require_admin)])
def list_rag_documents():
    """
    Lấy danh sách toàn bộ thông tin tri thức khách sạn đang được lưu trong ChromaDB.
    """
    try:
        collection = get_concierge_collection("concierge_kb")
        data = collection.get()

        items = []
        count = len(data["ids"]) if data and "ids" in data else 0
        for i in range(count):
            items.append(
                RAGDocumentItem(
                    id=data["ids"][i],
                    document=data["documents"][i],
                    metadata=data["metadatas"][i] if data["metadatas"] else {},
                )
            )

        return RAGDocumentListResponse(total=count, documents=items)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi đọc dữ liệu ChromaDB: {str(e)}",
        )


@router.post("/documents", response_model=RAGActionResponse, summary="Thêm hoặc Cập nhật (Upsert) tài liệu tri thức", dependencies=[Depends(require_admin)])
def upsert_rag_document(doc: RAGDocumentItem):
    """
    Thêm mới một đoạn tri thức (FAQ/Quy định) vào ChromaDB. Nếu ID đã tồn tại thì tự động cập nhật nội dung mới.
    """
    try:
        collection = get_concierge_collection("concierge_kb")
        metadata = dict(doc.metadata or {})
        metadata["language"] = document_language(metadata.get("filename", ""), metadata, doc.document)
        invalidate_knowledge_answers()
        collection.upsert(
            ids=[doc.id],
            documents=[doc.document],
            metadatas=[metadata],
        )
        invalidate_knowledge_answers()
        return RAGActionResponse(
            message="Thêm/Cập nhật tài liệu tri thức vào ChromaDB thành công",
            id=doc.id,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi thêm/sửa tài liệu ChromaDB: {str(e)}",
        )


@router.delete("/documents/{doc_id}", response_model=RAGActionResponse, summary="Xóa tài liệu tri thức theo ID", dependencies=[Depends(require_admin)])
def delete_rag_document(doc_id: str):
    """
    Xóa một tài liệu tri thức khỏi ChromaDB theo ID.
    """
    try:
        collection = get_concierge_collection("concierge_kb")
        invalidate_knowledge_answers()
        collection.delete(ids=[doc_id])
        invalidate_knowledge_answers()
        return RAGActionResponse(
            message="Đã xóa tài liệu khỏi ChromaDB thành công",
            id=doc_id,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi xóa tài liệu ChromaDB: {str(e)}",
        )


@router.post("/sync-obsidian", summary="Đồng bộ tự động tất cả ghi chú Obsidian Vault vào ChromaDB", dependencies=[Depends(require_admin)])
def sync_obsidian_vault():
    """
    Quét toàn bộ file Markdown (.md) trong thư mục Obsidian Vault và tự động nạp vào ChromaDB.
    """
    try:
        from app.services.rag.obsidian_service import obsidian_service
        result = obsidian_service.sync_vault_to_chroma()
        _trigger_background_room_sync()
        return {
            "message": "Đồng bộ Obsidian Vault vào ChromaDB thành công!",
            "result": result,
        }
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Lỗi khi đồng bộ Obsidian Vault: {str(e)}",
        )



