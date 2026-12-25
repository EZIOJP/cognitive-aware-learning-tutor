/**
 * react-super-mermaid ships its toolbar, menus, tooltips and hints hard-coded in
 * Traditional Chinese and exposes no locale option. We localise those UI strings
 * in the DOM instead of forking the package:
 *
 * - Only HTML text nodes and title / aria-label / placeholder attributes are touched.
 * - SVG subtrees are skipped, so diagram labels (user content) are never rewritten.
 * - Replacement is longest-key-first substring matching, so phrases win over words.
 *
 * Anything not in the table is left as-is (e.g. some validation warnings).
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const CJK_RE = /[\u2E80-\u9FFF\uFF00-\uFFEF\u3000-\u303F]/;

const UI_EN: Record<string, string> = {
  // ---- toolbar buttons (glyph + label as rendered) ----
  "➤ 選取": "➤ Select",
  "↘ 連線": "↘ Connect",
  "↘ 訊息": "↘ Message",
  "✋ 平移": "✋ Pan",
  "⇄ 雙向": "⇄ Bidirectional",
  "⌗ 整理": "⌗ Tidy",
  "⧉ 複製": "⧉ Copy",
  "✓ 已複製": "✓ Copied",
  "✏ 手繪": "✏ Sketch",
  "⛶ 全螢幕": "⛶ Fullscreen",
  "✕ 離開全螢幕": "✕ Exit fullscreen",
  "＋ 參與者": "＋ Participant",
  "＋ 訊息": "＋ Message",
  "＋ 筆記": "＋ Note",
  "✎ 文字": "✎ Text",
  "⇢ 實／虛": "⇢ Solid / dashed",
  "＋ 更多外形…": "＋ More shapes…",

  // ---- tooltips / labels ----
  "選取 / 移動（V）": "Select / move (V)",
  "選取 / 移動": "Select / move",
  "選取": "Select",
  "從節點拉出連線（E）": "Drag from a node to connect (E)",
  "連線(從節點拉線)": "Connect (drag from a node)",
  "從一條生命線拖到另一條，插入一則訊息（E）": "Drag from one lifeline to another to insert a message (E)",
  "從一條生命線拖到另一條": "Drag from one lifeline to another",
  "訊息模式：從一條生命線拖到另一條 · 選取模式：左右拖參與者換序、上下拖訊息改順序 · Delete 刪除選取":
    "Message mode: drag from one lifeline to another · Select mode: drag participants left/right to reorder, drag messages up/down · Delete to remove selection",
  "選取模式：左右拖參與者換序、上下拖訊息改順序": "Select mode: drag participants left/right to reorder, drag messages up/down",
  "ORID：在左側表單編輯四個階段的項目": "ORID: edit the four stages in the form on the left",
  "時間軸：在左側表單編輯區段 / 時間點 / 事件": "Timeline: edit sections / time points / events in the form on the left",
  "平移畫布": "Pan canvas",
  "畫布背景（底色 + 網點 / 網格，B）": "Canvas background (colour + dots / grid, B)",
  "畫布背景設定": "Canvas background settings",
  "編輯這則的文字（也可以直接雙擊）": "Edit this text (or double-click)",
  "編輯文字": "Edit text",
  "附加一則訊息（新增後直接編輯文字）": "Add a message (edit its text right after adding)",
  "附加一則筆記（新增後直接編輯文字）": "Add a note (edit its text right after adding)",
  "新增一位參與者（新增後直接改名）": "Add a participant (rename right after adding)",
  "切換實線 / 虛線箭頭": "Toggle solid / dashed arrow",
  "切換實/虛箭頭": "Toggle solid/dashed arrow",
  "切換箭頭": "Toggle arrow",
  "箭頭樣式（套用到選取的連線 / 新連線預設）": "Arrow style (applies to selected connectors / new default)",
  "雙向箭頭（起點也加箭頭）": "Bidirectional arrow (arrowhead at start too)",
  "流程方向": "Flow direction",
  "由上而下": "Top to bottom",
  "由左而右": "Left to right",
  "由下而上": "Bottom to top",
  "由右而左": "Right to left",
  "復原（Ctrl+Z）": "Undo (Ctrl+Z)",
  "重做（Ctrl+Y）": "Redo (Ctrl+Y)",
  "復原 / 重做": "Undo / redo",
  "刪除選取（Del）": "Delete selection (Del)",
  "刪除選取": "Delete selection",
  "刪除這一欄": "Delete this column",
  "刪除這個 section": "Delete this section",
  "刪除這個提交": "Delete this commit",
  "刪除這條分支": "Delete this branch",
  "顯示 / 隱藏 Mermaid 原始碼": "Show / hide Mermaid source",
  "匯出 PNG（2x）": "Export PNG (2x)",
  "匯出 PNG": "Export PNG",
  "匯出 SVG": "Export SVG",
  "匯出中…": "Exporting…",
  "匯出失敗:此圖含 HTML 標籤(foreignObject),請改用 SVG 匯出。":
    "Export failed: this diagram contains HTML labels (foreignObject). Use SVG export instead.",
  "複製圖片到剪貼簿": "Copy image to clipboard",
  "此環境不支援將圖片寫入剪貼簿。": "This environment can't write images to the clipboard.",
  "複製失敗，請手動選取": "Copy failed — please select manually",
  "手繪外觀（Excalidraw 風）↔ 簡潔": "Sketch look (Excalidraw style) ↔ clean",
  "鍵盤快捷鍵說明（?）": "Keyboard shortcuts (?)",
  "鍵盤快捷鍵": "Keyboard shortcuts",
  "顯示 / 隱藏此說明": "Show / hide this help",
  "全螢幕檢視（F）": "Fullscreen view (F)",
  "離開全螢幕（Esc）": "Exit fullscreen (Esc)",
  "離開全螢幕": "Exit fullscreen",
  "全螢幕": "Fullscreen",
  "符合視窗（0）": "Fit to view (0)",
  "符合視窗": "Fit to view",
  "放大（+）": "Zoom in (+)",
  "放大": "Zoom in",
  "縮小": "Zoom out",
  "實際大小（1）": "Actual size (1)",
  "自動整理排版": "Auto-tidy layout",
  "整理排版": "Auto-tidy layout",
  "在圖中搜尋（/ 或 Ctrl+F）": "Search diagram (/ or Ctrl+F)",
  "在圖中搜尋…（Enter 下一個 / Shift+Enter 上一個）": "Search diagram… (Enter next / Shift+Enter previous)",
  "在圖中搜尋…": "Search diagram…",
  "在圖中搜尋": "Search diagram",
  "展開檢查清單（C）": "Expand checklist (C)",
  "顯示 / 隱藏節點上的檢查提示（H）": "Show / hide node checks (H)",
  "檢查提示": "Checks",
  "檢查清單": "Checklist",
  "取消選取 / 關閉": "Deselect / close",
  "關閉原始碼面板": "Close source panel",
  "編輯 Mermaid 原始碼,按「套用」或 Ctrl+Enter 套用到圖": "Edit Mermaid source, then press Apply or Ctrl+Enter to apply it to the diagram",
  "套用原始碼變更到圖": "Apply source changes to diagram",
  "套用": "Apply",
  "原始碼": "Source",
  "新增節點工具": "Add node tool",
  "更多外形（新增節點）": "More shapes (add node)",
  "更多外形": "More shapes",
  "在圖上定位這個節點": "Locate this node on the diagram",
  "在此新增節點": "Add node here",
  "在該處新增節點": "Add node here",
  "在選取節點旁新增相連節點": "Add connected node beside selection",
  "新增節點": "Add node",
  "新增卡片": "Add card",
  "新增子節點": "Add child node",
  "新增參與者": "Add participant",
  "新增訊息": "Add message",
  "新增筆記": "Add note",
  "新增區段": "Add section",
  "新增欄位": "Add field",
  "新增任務": "Add task",
  "新增分支": "Add branch",
  "新增提交": "Add commit",
  "新增 section": "Add section",
  "改名": "Rename",
  "改欄位名稱": "Rename field",
  "改 section 名稱": "Rename section",
  "改分支名稱": "Rename branch",
  "改提交 id": "Rename commit id",
  "改標籤": "Edit label",
  "加標籤": "Add label",
  "移除標籤": "Remove label",
  "加回階段": "Restore stage",
  "升為上一層": "Promote to parent level",
  "解除群組": "Ungroup",
  "群組成 subgraph": "Group as subgraph",
  "群組 subgraph": "Group subgraph",
  "左右拖參與者換序": "Drag participants left/right to reorder",
  "右鍵": "Right-click",
  "情境選單(外形 / 顏色 / 對齊)": "Context menu (shape / colour / align)",
  "雙擊空白": "Double-click empty space",
  "雙擊節點": "Double-click node",
  "全選": "Select all",
  "複製 / 貼上": "Copy / paste",
  "原地複製": "Duplicate in place",
  "複製": "Copy",
  "貼上": "Paste",
  "水平置中": "Align horizontal centres",
  "垂直置中": "Align vertical centres",
  "水平均分": "Distribute horizontally",
  "垂直均分": "Distribute vertically",
  "靠左對齊": "Align left",
  "靠右對齊": "Align right",
  "靠上對齊": "Align top",
  "靠下對齊": "Align bottom",
  "對齊": "Align",
  "上色": "Colour",
  "自訂底色": "Custom background",
  "自訂顏色": "Custom colour",
  "底色": "Background",
  "網點": "Dots",
  "網格": "Grid",
  "預設 / 透明": "Default / transparent",
  "淺灰": "Light grey",
  "淺玫瑰": "Light rose",
  "淺藍": "Light blue",
  "淺黃": "Light yellow",
  "線型": "Line style",
  "實線": "Solid",
  "虛線": "Dashed",
  "粗線": "Thick",
  "隱形(不顯示連線)": "Hidden (no line)",
  "無箭頭": "No arrow",
  "箭頭": "Arrow",
  "開放": "Open",
  "三角(繼承)": "Triangle (inheritance)",
  "實心菱(組合)": "Filled diamond (composition)",
  "空心菱(聚合)": "Hollow diamond (aggregation)",
  "圓點": "Dot",
  "雙向": "Bidirectional",
  "實／虛": "solid / dashed",
  "交叉": "Cross",
  "回退提交(打叉)": "Revert commit (cross)",
  "合併": "Merge",
  "復原": "Undo",
  "重做": "Redo",
  "刪除": "Delete ",
  "上移": "Move up ",
  "下移": "Move down ",

  // ---- node shapes (META labels) ----
  "方框": "Rectangle",
  "圓角": "Rounded",
  "膠囊": "Stadium",
  "子流程": "Subroutine",
  "資料庫": "Database",
  "圓形": "Circle",
  "雙圈": "Double circle",
  "菱形": "Diamond",
  "六角": "Hexagon",
  "旗標": "Flag",
  "梯形(倒)": "Inverted trapezoid",
  "梯形": "Trapezoid",
  "平行四邊形(左)": "Parallelogram (left)",
  "平行四邊形": "Parallelogram",
  "橢圓": "Ellipse",
  "分岔/匯合": "Fork / join",
  "選擇": "Choice",
  "起始": "Start",
  "結束": "End",
  "實體": "Entity",
  "角色": "Actor",
  "需求": "Requirement",
  "元素": "Element",
  "資料點": "Data point",
  "人員": "Person",
  "系統": "System",
  "佇列": "Queue",
  "卡片": "Card",
  "任務": "Task",
  "服務": "Service",
  "提供服務": "Provide service",
  "扇形": "Slice",
  "原樣保留": "Keep as-is",
  "節點": "node",
  "參與者": "participant",
  "訊息": "message",
  "筆記": "note",
  "文字": "text",
  "欄位": "field",
  "事件": "event",
  "區段": "section",
  "時間點": "time point",
  "項目": "item",
  "階段": "stage",
  "新增": "Add ",
  "時間軸": "Timeline",
  "狀態圖": "State diagram",
  "類別圖": "Class diagram",
  "流程圖": "Flowchart",
  "序列圖": "Sequence diagram",
  "需求圖": "Requirement diagram",
  "象限圖": "Quadrant chart",
  "心智圖": "Mind map",
  "架構圖": "Architecture diagram",
  "積木圖": "Block diagram",
  "封包圖": "Packet diagram",
  "圓餅圖": "Pie chart",
  "流量圖": "Sankey diagram",
  "旅程圖": "Journey",
  "甘特圖": "Gantt chart",
  "看板": "Kanban",
  "ER 圖": "ER diagram",
  "XY 圖": "XY chart",
  "C4 情境圖": "C4 context diagram",
  "Git 線圖": "Git graph",
  "類別": "Class",
  "狀態": "State",
  "標題": "Title",
  "來源埠": "Source port",
  "目的埠": "Target port",
};

const KEYS = Object.keys(UI_EN).sort((a, b) => b.length - a.length);

/** Localise one UI string (longest matching key wins). */
export function localizeSuperMermaidString(text: string): string {
  if (!CJK_RE.test(text)) return text;
  let out = text;
  for (const zh of KEYS) {
    if (out.includes(zh)) out = out.split(zh).join(UI_EN[zh]);
  }
  return out;
}

const ATTRS = ["title", "aria-label", "placeholder"] as const;

/**
 * Walk the editor host and localise HTML text + UI attributes.
 * SVG subtrees are rejected by the walker, so diagram content is never touched.
 * Idempotent: once a string is English it no longer matches any key.
 */
export function localizeSuperMermaidUi(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE && (node as Element).namespaceURI === SVG_NS) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let node: Node | null = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const cur = node.nodeValue ?? "";
      if (CJK_RE.test(cur)) {
        const next = localizeSuperMermaidString(cur);
        if (next !== cur) node.nodeValue = next;
      }
    } else {
      const el = node as Element;
      for (const attr of ATTRS) {
        const cur = el.getAttribute(attr);
        if (cur && CJK_RE.test(cur)) {
          const next = localizeSuperMermaidString(cur);
          if (next !== cur) el.setAttribute(attr, next);
        }
      }
    }
    node = walker.nextNode();
  }
}
