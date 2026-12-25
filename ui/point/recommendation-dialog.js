import { icon } from '../../utils/icons.js';
import { escapeHtml } from '../../utils/dom.js';
import { getSettings } from '../../runtime/settings.js';

// 菜单与衣橱共用弹窗交互，关闭只释放视图，任务仍由各自的控制器持有。

export function createRecommendationDialog({
    kind, title, indexKey, getRoot, getTheme, read, getController, imageController,
    renderView, disposeImages, setExpanded, refreshDrawer, showImageError,
}) {
    function render({ busy = getController()?.busy?.() || false, index = null } = {}) {
        const host = getRoot()?.querySelector(`#sp-${kind}-content`);
        if (!host) return;
        renderView(host, read(), { escapeHtml, busy, controller: imageController, index });
    }

    function open() {
        const currentTheme = getTheme();
        if (!getRoot() || getRoot().querySelector(`#sp-${kind}-dialog`)) return;
        const overlay = document.createElement('div');
        overlay.id = `sp-${kind}-dialog`;
        const forcedTheme = (getSettings().themeMode || 'auto') !== 'auto' ? ` sp-forced-${currentTheme}` : '';
        overlay.className = `sp-dialog-overlay sp-${kind}-overlay sp-root sp-${currentTheme}${forcedTheme}`;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', `sp-${kind}-dialog-title`);
        overlay.innerHTML = `<section class="sp-dialog-sheet sp-${kind}-sheet">
            <header class="sp-${kind}-dialog-head">
                <h2 id="sp-${kind}-dialog-title">${title}</h2>
                <button class="sp-${kind}-dialog-close" type="button" data-${kind}-close aria-label="关闭${title}" title="关闭">${icon("x")}</button>
            </header>
            <div id="sp-${kind}-content" class="sp-${kind}-content"></div>
        </section>`;
        getRoot().querySelector('#sp-dialog-overlay-host')?.appendChild(overlay);
        render();
        overlay.querySelector(`[data-${kind}-close]`)?.focus();
    }

    function bind() {
        const host = getRoot()?.querySelector('#sp-dialog-overlay-host');
        if (!host) return;
        const dismiss = overlay => {
            disposeImages(overlay);
            overlay?.remove();
        };
        host.addEventListener('click', event => {
            const close = event.target.closest?.(`[data-${kind}-close]`);
            const overlay = event.target.closest?.(`#sp-${kind}-dialog`);
            if (close || (overlay && event.target === overlay)) {
                dismiss(overlay);
                return;
            }
            const imageToggle = event.target.closest?.(`.sp-${kind}-image-toggle, .sp-${kind}-description`);
            if (imageToggle && overlay) {
                if (imageToggle.classList.contains(`sp-${kind}-description`) && (getRoot().getSelection?.() || window.getSelection())?.toString()) return;
                const drawer = imageToggle.closest(`.sp-${kind}-image`);
                const toggle = drawer.querySelector(`.sp-${kind}-image-toggle`);
                setExpanded(drawer, toggle.getAttribute('aria-expanded') !== 'true');
                refreshDrawer(drawer, read(), imageController, escapeHtml);
                return;
            }
            const imageAction = event.target.closest?.(`.sp-${kind}-image-generate, .sp-${kind}-image-cancel`);
            if (imageAction && overlay) {
                const index = Number(imageAction.closest(`.sp-${kind}-image`).dataset[indexKey]);
                if (imageAction.classList.contains(`sp-${kind}-image-cancel`)) imageController.cancel(read(), index);
                else {
                    setExpanded(imageAction.closest(`.sp-${kind}-image`), true);
                    void imageController.run(index);
                }
                return;
            }
            const action = event.target.closest?.(`.sp-${kind}-generate, .sp-${kind}-cancel`);
            if (!action || !event.target.closest?.(`#sp-${kind}-dialog`)) return;
            if (action.classList.contains(`sp-${kind}-cancel`)) getController()?.cancel('user-cancel');
            else void getController()?.run();
        });
        host.addEventListener('error', event => showImageError(event.target), true);
        host.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            const overlay = event.target.closest?.(`#sp-${kind}-dialog`);
            if (overlay) dismiss(overlay);
        });
    }

    return { render, open, bind };
}
