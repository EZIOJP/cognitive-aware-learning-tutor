"""Last-read stamps for topic cards and questions. Same vocab_app.db, not a second bank."""

from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from backend.db.base import Base


class LearningRead(Base):
    __tablename__ = "learning_reads"
    __table_args__ = (UniqueConstraint("user_id", "item_kind", "item_id", name="uq_learning_reads_user_item"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    item_kind: Mapped[str] = mapped_column(String(16), index=True)
    item_id: Mapped[str] = mapped_column(String(200), index=True)
    last_read_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    read_count: Mapped[int] = mapped_column(Integer, default=1)
