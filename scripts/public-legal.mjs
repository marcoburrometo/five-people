export function publicLegalContact(env) {
  const operatorName = env.PUBLIC_LEGAL_OPERATOR_NAME;
  const contactEmail = env.PUBLIC_LEGAL_CONTACT_EMAIL;
  if (
    typeof operatorName !== 'string' ||
    !operatorName.trim() ||
    operatorName !== operatorName.trim() ||
    operatorName.length > 160
  )
    throw new Error(
      'PUBLIC_LEGAL_OPERATOR_NAME must contain the public operator name',
    );
  if (
    typeof contactEmail !== 'string' ||
    contactEmail !== contactEmail.trim() ||
    contactEmail.length > 254 ||
    !/^[^\s@<>"]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/i.test(
      contactEmail,
    )
  )
    throw new Error(
      'PUBLIC_LEGAL_CONTACT_EMAIL must contain a public contact email',
    );
  return { operatorName, contactEmail };
}

export function publicLegalMarkup(env) {
  const { operatorName, contactEmail } = publicLegalContact(env);
  const escapeHtml = (text) =>
    text.replace(
      /[&<>"']/g,
      (character) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[character],
    );
  return `<p>Service operator: <strong>${escapeHtml(operatorName)}</strong>.</p>
        <p>For payment issues, refund requests, privacy requests and complaints, contact <a href="mailto:${escapeHtml(encodeURIComponent(contactEmail))}">${escapeHtml(contactEmail)}</a>.</p>`;
}
