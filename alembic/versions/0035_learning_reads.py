"""Last-read stamps for topic cards and questions."""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0035_learning_reads"
down_revision: Union[str, None] = "0034_enforcer_runtime"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("learning_reads"):
        return
    op.create_table(
        "learning_reads",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("item_kind", sa.String(length=16), nullable=False),
        sa.Column("item_id", sa.String(length=200), nullable=False),
        sa.Column("last_read_at", sa.DateTime(), nullable=False),
        sa.Column("read_count", sa.Integer(), nullable=False, server_default="1"),
        sa.UniqueConstraint("user_id", "item_kind", "item_id", name="uq_learning_reads_user_item"),
    )
    op.create_index("ix_learning_reads_user_id", "learning_reads", ["user_id"])
    op.create_index("ix_learning_reads_item_kind", "learning_reads", ["item_kind"])
    op.create_index("ix_learning_reads_item_id", "learning_reads", ["item_id"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("learning_reads"):
        op.drop_table("learning_reads")
