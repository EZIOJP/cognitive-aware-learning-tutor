export function noteTopicDomId(tag: string): string {
  const raw = (tag || "").trim();
  const match = raw.match(/^((?:MT|M|L)\d+-(?:T|C)\d+)/i);
  return `note-topic-${(match ? match[1] : raw).toUpperCase()}`;
}

function nearestScroller(start: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = start.parentElement;
  while (node) {
    const style = window.getComputedStyle(node);
    const canScroll = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8;
    if (canScroll) return node;
    node = node.parentElement;
  }
  return null;
}

export function scrollNoteToTopic(root: ParentNode | null | undefined, tag: string): boolean {
  const id = noteTopicDomId(tag);
  if (!id || id === "note-topic-") return false;
  const scope = root ?? document;
  const heading = scope.querySelector(`#${CSS.escape(id)}`);
  if (!(heading instanceof HTMLElement)) return false;
  const scroller = nearestScroller(heading);
  if (scroller) {
    const top = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16;
    scroller.scrollTop = Math.max(0, top);
    return true;
  }
  heading.scrollIntoView({ block: "start" });
  return true;
}
