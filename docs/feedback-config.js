// CloudLink feedback tab. The one place to configure it.
// Paste the "Feedback" address from Cortex Settings -> CloudLink into endpoint after deploying.
// While endpoint is empty nothing is loaded and no tab shows.
(function () {
  var FEEDBACK = {
    app: 'WorldSim',
    version: '0.1.0',
    endpoint: 'https://cortex-cloudlink.rdonegan2005.workers.dev/api/feedback/63a319df911593f7962f6989',
  };
  if (!FEEDBACK.endpoint) return;
  var s = document.createElement('script');
  s.src = 'feedback.js';
  s.defer = true;
  s.setAttribute('data-app', FEEDBACK.app);
  s.setAttribute('data-version', FEEDBACK.version);
  s.setAttribute('data-endpoint', FEEDBACK.endpoint);
  // the tab sits in the header (index.html #feedbackSlot), never over the canvas or controls
  s.setAttribute('data-slot', '#feedbackSlot');
  document.head.appendChild(s);
})();
