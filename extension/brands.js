(function () {
  const BRANDS = [
    {
      id: 'amazon',
      name: 'Amazon',
      domains: [
        'amazon.com',
        'amazon.co.uk',
        'amazon.in',
        'amazon.de',
        'amazon.fr',
        'amazon.es',
        'amazon.it',
        'amazon.ca',
        'amazon.com.au',
        'amazon.co.jp',
      ],
    },
    { id: 'apple', name: 'Apple', domains: ['apple.com', 'icloud.com'] },
    { id: 'discord', name: 'Discord', domains: ['discord.com', 'discord.gg'] },
    { id: 'facebook', name: 'Facebook', domains: ['facebook.com', 'fb.com'] },
    { id: 'github', name: 'GitHub', domains: ['github.com'] },
    {
      id: 'google',
      name: 'Google',
      domains: [
        'google.com',
        'gmail.com',
        'google.co.uk',
        'google.ca',
        'google.de',
        'google.fr',
        'google.co.in',
        'google.com.au',
      ],
    },
    { id: 'instagram', name: 'Instagram', domains: ['instagram.com'] },
    { id: 'linkedin', name: 'LinkedIn', domains: ['linkedin.com', 'lnkd.in'] },
    {
      id: 'microsoft',
      name: 'Microsoft',
      domains: ['microsoft.com', 'live.com', 'office.com', 'outlook.com', 'microsoftonline.com'],
    },
    { id: 'netflix', name: 'Netflix', domains: ['netflix.com'] },
    { id: 'reddit', name: 'Reddit', domains: ['reddit.com', 'redd.it'] },
    { id: 'spotify', name: 'Spotify', domains: ['spotify.com'] },
    { id: 'x', name: 'X', domains: ['x.com', 'twitter.com'] },
    { id: 'youtube', name: 'YouTube', domains: ['youtube.com', 'youtu.be'] },
  ];

  function find(hostname) {
    if (!hostname) return null;
    const host = String(hostname).toLowerCase().replace(/^www\./, '');

    return (
      BRANDS.find((brand) =>
        brand.domains.some((domain) => host === domain || host.endsWith(`.${domain}`)),
      ) || null
    );
  }

  function iconUrl(brand) {
    return brand ? `icons/brands/${brand.id}.svg` : '';
  }

  // Also usable from the service worker via importScripts (no `window` there).
  globalThis.KeyChainBrands = { list: BRANDS, find, iconUrl };
})();
