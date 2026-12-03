// Keep the install worker within this directory. Let the network serve every asset.
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") event.respondWith(fetch(event.request));
});
