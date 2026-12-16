// Cloudflare Web Analytics: counts page views without cookies or local storage.
// Paste the site token from Cloudflare (Analytics & Logs > Web Analytics) between the quotes.
// While it is empty, nothing loads and nothing is counted.
(function () {
  var TOKEN = "426f7ab2717541f2a2748c303c965323";
  if (!TOKEN) return;
  var s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", JSON.stringify({ token: TOKEN, spa: false }));
  document.head.appendChild(s);
})();
