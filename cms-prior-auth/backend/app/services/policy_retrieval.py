import math
from typing import Dict, Any, List, Optional
from sqlalchemy import text
from app.db.pg import session_scope
from app.core.config import settings
from app.services.embedding import get_embedding_provider

def cosine_similarity(v1: List[float], v2: List[float]) -> float:
    """Computes the cosine similarity between two vectors."""
    dot_product = sum(a * b for a, b in zip(v1, v2))
    magnitude1 = math.sqrt(sum(a * a for a in v1))
    magnitude2 = math.sqrt(sum(b * b for b in v2))
    if magnitude1 == 0 or magnitude2 == 0:
        return 0.0
    return dot_product / (magnitude1 * magnitude2)

class PolicyRetrievalService:
    @staticmethod
    def retrieve_policy_chunks(
        query: str,
        policy_scope: Optional[Dict[str, List[str]]] = None,
        document_versions: Optional[Dict[str, str]] = None,
        sections: Optional[List[str]] = None,
        top_k: int = 8,
        unrestricted: bool = False
    ) -> Dict[str, Any]:
        """Performs metadata-restricted hybrid vector search to retrieve relevant policy sections."""
        warnings: List[str] = []
        
        # 1. Scope Validation
        ids = []
        if policy_scope:
            if policy_scope.get("ncd_ids"):
                ids.extend(policy_scope["ncd_ids"])
            if policy_scope.get("lcd_ids"):
                ids.extend(policy_scope["lcd_ids"])
            if policy_scope.get("article_ids"):
                ids.extend(policy_scope["article_ids"])
                
        # "If no policy scope is provided, the normal prior-auth pathway should reject or explicitly mark the retrieval as unrestricted/debug mode."
        if not ids and not unrestricted:
            raise ValueError(
                "RAG policy scope is empty. Prior-authorization retrieval must restrict vector search boundaries. "
                "Set unrestricted=True to run debug/unrestricted queries."
            )
            
        # 2. Embed the query. If embeddings are unavailable we say so; we never pretend semantic search ran.
        try:
            provider = get_embedding_provider()
            query_vector = provider.get_embedding(query)
        except Exception as e:
            return {"results": [], "warnings": [f"SEMANTIC_SEARCH_UNAVAILABLE: query embedding failed ({type(e).__name__}: {e})"]}

        # 3. pgvector similarity search on Neon, restricted to the resolved policy scope.
        where, params = ["embedding IS NOT NULL"], {"q": "[" + ",".join(repr(float(x)) for x in query_vector) + "]", "k": int(top_k)}
        if ids:
            where.append("document_id = ANY(:ids)")
            params["ids"] = list(ids)
        if sections:
            where.append("section = ANY(:sections)")
            params["sections"] = list(sections)
        sql = text(
            "SELECT document_type, document_id, document_version, title, section, chunk_order, text, source_field, "
            "1 - (embedding <=> CAST(:q AS vector)) AS score "
            f"FROM policy_chunks WHERE {' AND '.join(where)} "
            "ORDER BY embedding <=> CAST(:q AS vector) LIMIT :k"
        )
        with session_scope() as s:
            results = [dict(r._mapping) for r in s.execute(sql, params)]
        if not results:
            warnings.append("POLICY_CHUNKS_NOT_INDEXED: no embedded policy chunks exist in Neon for the resolved policy scope.")

        # 5. Filter version boundaries & generate citations
        filtered_results = []
        for item in results:
            doc_id = item["document_id"]
            doc_version = item.get("document_version", "1")
            doc_type = item["document_type"]
            
            # Version restricted filter check
            if document_versions and doc_id in document_versions:
                expected_ver = document_versions[doc_id]
                if doc_version != expected_ver:
                    warnings.append(f"VERSION_NOT_INDEXED: Chunk from {doc_type} {doc_id} has version {doc_version}, but requested {expected_ver}.")
                    continue
                    
            # Generate stable citation format: LCD:L40330:v8:Coverage_Indications:chunk_03
            clean_section = re.sub(r'[^A-Za-z0-9]', '_', item["section"])
            chunk_order_str = f"chunk_{item['chunk_order']:02d}"
            citation_str = f"{doc_type.upper()}:{doc_id}:v{doc_version or '1'}:{clean_section}:{chunk_order_str}"
            
            item["citation"] = {
                "document_id": doc_id,
                "section": item["section"],
                "chunk_id": citation_str
            }
            
            # Score rename check
            item["score"] = float(item["score"])
            filtered_results.append(item)

        return {
            "results": filtered_results,
            "warnings": list(set(warnings))
        }
import re
