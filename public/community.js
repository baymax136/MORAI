const expiry = document.getElementById('community-expiry');
const invite = document.getElementById('community-invite');
const notice = document.getElementById('community-expired');
const expiresAt = Date.parse(`${expiry.dateTime}T00:00:00+08:00`);

function showCurrentInvite() {
  const expired = Date.now() >= expiresAt;
  invite.hidden = expired;
  notice.hidden = !expired;
}

showCurrentInvite();
window.addEventListener('pageshow', showCurrentInvite);
window.addEventListener('focus', showCurrentInvite);
