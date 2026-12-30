// 仅在一个 verify 生命周期内比较面板的可见行。位移证据不能取自同窗旁栏、
// 动画、轮子回执或整页替换，也不让父行与其内部标签重复计票。
const ROW_ROLES =
  /^(?:row|cell|listitem|dataitem|treeitem|item|menuitem|tab|link|button|text|statictext)$/u;
const NESTED_ROLES =
  /^(?:scrollarea|scrollview|scrollpane|scrollbar|list|listbox|menu|grid|table|tree|outline|datagrid|pane|panel|document|webarea)$/u;
const MIN_MOVEMENT_PX = 8;
const GEOMETRY_TOLERANCE_PX = 1;

function validBounds(bounds) {
  return (
    Array.isArray(bounds) &&
    bounds.length === 4 &&
    bounds.every(Number.isFinite) &&
    bounds[2] > 0 &&
    bounds[3] > 0
  );
}

function inPanel([x, y, w, h], [left, top, width, height]) {
  const cx = x + w / 2,
    cy = y + h / 2;
  return cx >= left && cx < left + width && cy >= top && cy < top + height;
}

function panelAnchors(rows, panel) {
  const anchors = new Map(),
    names = new Set(),
    repeatedNames = new Set();
  const idCounts = new Map();
  const parents = new Set([panel.index]);
  for (const row of rows) {
    const id = row.stable_id;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    if (!parents.has(row.parent_index) || row.visible !== true || row.sensitive === true) continue;
    const role =
      typeof row.role === "string" ? row.role.toLowerCase().replace(/^ax|[ _-]/gu, "") : "";
    if (!role || NESTED_ROLES.test(role)) continue;
    if (!ROW_ROLES.test(role)) {
      parents.add(row.index);
      continue;
    }
    if (!validBounds(row.bounds) || !inPanel(row.bounds, panel.bounds)) continue;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    if (names.has(name)) repeatedNames.add(name);
    names.add(name);
    if (typeof id === "string" && id.trim()) anchors.set(id, { name, role, bounds: row.bounds });
  }
  for (const [id, anchor] of anchors) {
    if (idCounts.get(id) !== 1 || repeatedNames.has(anchor.name)) anchors.delete(id);
  }
  return anchors;
}

export function createScrollCheck(direction) {
  const axis = direction === "down" || direction === "up" ? 1 : 0;
  const sign = direction === "down" || direction === "right" ? -1 : 1;
  let before, frame;
  return (panel, rows, original) => {
    if (panel.visible !== true || !validBounds(panel.bounds)) return "unreadable";
    // 面板本身移动或缩放时，同一批行也会一起位移，不能据此确认滚动。
    const expected = original ? original.bounds : frame;
    if (!validBounds(expected) || !panel.bounds.every((v, i) => v === expected[i]))
      return "target_changed";
    const anchors = panelAnchors(rows, panel);
    if (original) {
      before = anchors;
      frame = panel.bounds;
      if (new Set([...before.values()].map((row) => row.bounds[axis])).size < 2)
        return "insufficient_anchors";
      return;
    }
    let distance;
    const moved = new Set();
    for (const [id, start] of before) {
      const end = anchors.get(id);
      if (!end || start.name !== end.name || start.role !== end.role) continue;
      const from = start.bounds,
        to = end.bounds;
      if (
        from[2] !== to[2] ||
        from[3] !== to[3] ||
        Math.abs(from[1 - axis] - to[1 - axis]) > GEOMETRY_TOLERANCE_PX
      )
        continue;
      const shift = sign * (to[axis] - from[axis]);
      if (shift <= -MIN_MOVEMENT_PX) return "opposite_direction";
      if (shift < MIN_MOVEMENT_PX) continue;
      distance ??= shift;
      if (Math.abs(shift - distance) > GEOMETRY_TOLERANCE_PX) return "ambiguous";
      moved.add(from[axis]);
    }
    if (moved.size >= 2) return "scrolled";
  };
}
