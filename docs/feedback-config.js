// CloudLink feedback tab. The one place to configure it.
// Paste the "Feedback" address from Cortex Settings -> CloudLink into endpoint after deploying.
// While endpoint is empty nothing is loaded and no tab shows.
(function () {
  var FEEDBACK = {
    app: 'WorldSim',
    version: '0.1.0',
    endpoint: '', // e.g. 'https://cortex-cloudlink.<you>.workers.dev/api/feedback/<key>'
  };
  if (!FEEDBACK.endpoint) return;
  var s = document.createElement('script');
  s.src = 'feedback.js';
  s.defer = true;
  s.setAttribute('data-app', FEEDBACK.app);
  s.setAttribute('data-version', FEEDBACK.version);
  s.setAttribute('data-endpoint', FEEDBACK.endpoint);
  document.head.appendChild(s);
})();
