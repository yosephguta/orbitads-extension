// One-time microphone grant for the extension origin. A normal tab reliably shows
// the browser's mic prompt; granting it here carries to the side panel (same origin),
// so hold-to-talk in Practice works afterward.
const btn = document.getElementById("req");
const status = document.getElementById("status");

btn.addEventListener("click", async () => {
  status.textContent = "Requesting access…";
  status.className = "";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());  // we only needed the grant
    status.textContent = "✅ Microphone enabled. Close this tab and return to the side panel — hold-to-talk will work now.";
    status.className = "ok";
  } catch (e) {
    status.textContent = "❌ Access was blocked (" + (e && e.name ? e.name : "error") +
      "). Click the camera/mic icon in the address bar, allow the microphone, then try again.";
    status.className = "err";
  }
});
