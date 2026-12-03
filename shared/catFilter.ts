/**
 * The category ticks of the Transactions filter. A main category's id stands for everything in it;
 * a subcategory's id for that part alone. So a ticked main never sits next to its own subcategories.
 */
export function toggleCategory(sel: ReadonlySet<string>, id: string, subs: readonly string[], parentId?: string): Set<string> {
  const next = new Set(sel);
  if (!parentId) {
    const on = next.has(id);
    for (const s of subs) next.delete(s);
    if (on) next.delete(id); else next.add(id);
  } else if (next.delete(parentId)) {
    // the whole category was ticked: taking one part out leaves the other parts
    for (const s of subs) if (s !== id) next.add(s);
  } else if (!next.delete(id)) {
    // all parts ticked is still not the whole category: entries with no subcategory stay out
    next.add(id);
  }
  return next;
}
