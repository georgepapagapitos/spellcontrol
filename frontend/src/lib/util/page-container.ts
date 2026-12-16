/**
 * Turns on the `page` size container on `.app-main` only in an engine where a
 * query container leaves `position: fixed` alone (STYLE_GUIDE § Responsive,
 * "Large text reflows").
 *
 * The spec once had `container-type` apply layout containment, which makes the
 * element the containing block of every fixed descendant and a stacking
 * context. Chrome dropped that in 129 and Safari in 18.4. In an engine that
 * still applies it, a container on `.app-main` would trap every overlay
 * rendered inside the page (the playtest takeover, in-tree sheets) and paint
 * it under the tab bar. So the engine is asked, not assumed: a fixed box inside
 * an off-screen container either sits at the viewport's top (free) or at the
 * container's (trapped). A trapped engine keeps the layout main shipped before
 * E1164, without the large-text reflow; nothing gets worse.
 */
export const PAGE_CONTAINER_CLASS = 'page-container';

export function containerLeavesFixedAlone(doc: Document = document): boolean {
  const host = doc.createElement('div');
  host.style.cssText =
    'container-type:inline-size;position:absolute;top:-500px;left:0;width:1px;height:1px;visibility:hidden';
  const probe = doc.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px';
  host.appendChild(probe);
  doc.body.appendChild(host);
  const free = probe.getBoundingClientRect().top > -250;
  host.remove();
  return free;
}

export function installPageContainer(doc: Document = document): void {
  doc.documentElement.classList.toggle(PAGE_CONTAINER_CLASS, containerLeavesFixedAlone(doc));
}
