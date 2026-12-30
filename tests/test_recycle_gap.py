from backend.quiz.importance import recycle_insert_index


class _Fixed:
    def randint(self, a, b):
        return a


def test_recycle_gap_is_four_to_five():
    pos = recycle_insert_index(0, 12, rng=_Fixed())
    assert pos == 5  # current 0 + 1 + skip 4


def test_recycle_appends_when_fewer_than_four_remain():
    assert recycle_insert_index(8, 10, rng=_Fixed()) == 10
