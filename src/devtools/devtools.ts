/** Registers the "Nuxt-XRay" panel and forwards panel visibility so inspection can pause when hidden. */
interface PanelWindow extends Window {
  __vni?: { setVisible(visible: boolean): void };
}

chrome.devtools.panels.create('Nuxt-XRay', 'icons/icon-32.png', 'panel.html', (panel) => {
  let panelWindow: PanelWindow | null = null;
  panel.onShown.addListener((w) => {
    panelWindow = w as PanelWindow;
    panelWindow.__vni?.setVisible(true);
  });
  panel.onHidden.addListener(() => panelWindow?.__vni?.setVisible(false));
});
