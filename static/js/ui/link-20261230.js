export function createLinkIcon(link) {
    const icon = document.createElement('span');
    icon.className = 'link-icon';
    const initial = (link.title || '?').charAt(0);
    if (link.icon) {
        const img = document.createElement('img');
        img.src = '/static/icons/' + encodeURIComponent(link.icon);
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('error', () => { icon.textContent = initial; });
        icon.appendChild(img);
    } else {
        icon.textContent = initial;
    }
    return icon;
}

// 补全省略协议的网址，例如 github.com
export function normalizeUrlInput(url) {
    const trimmed = (url || '').trim();
    if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
        return trimmed;
    }
    return 'https://' + trimmed;
}
