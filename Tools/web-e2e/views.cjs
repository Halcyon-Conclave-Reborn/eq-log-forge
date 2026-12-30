// Shows one view of the raid report before a check reads or clicks it: asks the page to open it ('forge:open', which the
// tab shell answers by switching tabs) and waits until the view's root ([data-view="<view>"]) is visible.
async function showView(page, view, params = {}) {
  await page.evaluate(({ tab, params }) =>
    document.dispatchEvent(new CustomEvent('forge:open', { detail: { ...params, tab } })), { tab: view, params });
  await page.locator(`[data-view="${view}"]`).first().waitFor({ state: 'visible', timeout: 30000 });
}

module.exports = { showView };
