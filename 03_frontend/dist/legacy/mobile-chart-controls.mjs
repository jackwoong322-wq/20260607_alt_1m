export function setupMobileChartControls(document) {
    const window = document.defaultView;
    const trigger = document.getElementById('openMobileChartControls');
    const dialog = document.getElementById('mobileChartControls');
    const content = dialog.querySelector('.mobile-controls-body');
    const panels = [...document.querySelectorAll('.sidebar, .chart-toolbar, #legend, #statsBar')]
        .map(panel => ({ panel, parent: panel.parentElement, next: panel.nextSibling }));
    // Move the existing controls so both layouts share their selection and event handlers.
    trigger.addEventListener('click', () => {
        if (dialog.open)
            return;
        for (const { panel } of panels)
            content.append(panel);
        dialog.showModal();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open)
            return;
        for (const { panel, parent, next } of panels)
            parent.insertBefore(panel, next);
    });
    window.addEventListener('resize', () => {
        if (dialog.open && window.getComputedStyle(trigger).display === 'none')
            dialog.close();
    });
}
