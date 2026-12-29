// The coin menu starts folded so the chart gets the full width.
export function setupCoinMenuToggle(document) {
    const button = document.getElementById('toggleCoinMenu');
    const menu = document.getElementById('coinMenu');
    const container = menu.parentElement;
    const toggle = (open) => {
        container.classList.toggle('coins-open', open);
        button.setAttribute('aria-expanded', String(open));
        if (open)
            document.getElementById('searchInput').focus();
    };
    button.addEventListener('click', () => toggle(button.getAttribute('aria-expanded') !== 'true'));
    // Listen on the page: picking a coin leaves the focus outside the menu.
    document.addEventListener('keydown', event => {
        // On phones the menu sits inside the settings dialog, which handles Escape itself.
        if (event.key !== 'Escape' || !container.classList.contains('coins-open') || menu.parentElement !== container)
            return;
        toggle(false);
        button.focus();
    });
}
