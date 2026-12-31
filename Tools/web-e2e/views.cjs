// Shows one view of the raid report before a check reads or clicks it: asks the page to open it ('forge:open', which the
// tab shell answers by switching tabs) and waits until the view's root ([data-view="<view>"]) is visible.
async function showView(page, view, params = {}) {
  await page.evaluate(({ tab, params }) =>
    document.dispatchEvent(new CustomEvent('forge:open', { detail: { ...params, tab } })), { tab: view, params });
  await page.locator(`[data-view="${view}"]`).first().waitFor({ state: 'visible', timeout: 30000 });
}

// Shows the fight picker whole, before a check clicks its chips or tree: the page scrolled to the top of the report (so
// the picker isn't pinned and folded) and the fight tree opened.
async function showPicker(page) {
  await page.evaluate(() => {
    const report = document.getElementById('report');
    if (report && !report.hidden) window.scrollTo(0, Math.max(0, report.getBoundingClientRect().top + window.scrollY - 8));
    window.ForgeViews?.segments?.expand?.(true);
  });
  await page.waitForFunction(() => !document.querySelector('#report.pinned'), null, { timeout: 10000 }).catch(() => {});
}

module.exports = { showView, showPicker };