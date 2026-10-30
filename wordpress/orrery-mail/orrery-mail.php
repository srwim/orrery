<?php
/**
 * Plugin Name: Orrery Mail
 * Description: Sends your Orrery booking emails (confirmations, reminders, cancellations) from this site, using its own mail setup through wp_mail(). Connect it in Orrery under Setup, Connections, with the site address and the shared secret shown under Settings, Orrery Mail.
 * Version: 1.0.0
 * Author: Consolidated Technologies LLC (Orrery by Arok.AI)
 * License: GPL-2.0-or-later
 * Requires at least: 6.0
 * Requires PHP: 7.4
 */

if (!defined('ABSPATH')) exit;

const ORRERY_MAIL_OPTION = 'orrery_mail_secret';
const ORRERY_MAIL_WINDOW = 300; // seconds a signed request stays valid

register_activation_hook(__FILE__, function () {
	if (!get_option(ORRERY_MAIL_OPTION)) add_option(ORRERY_MAIL_OPTION, wp_generate_password(48, false), '', false);
});

add_action('rest_api_init', function () {
	register_rest_route('orrery/v1', '/mail', [
		'methods' => 'POST',
		'callback' => 'orrery_mail_send',
		'permission_callback' => 'orrery_mail_verify',
	]);
	// Orrery calls this when the business connects the site, to check the secret and learn the sending address.
	register_rest_route('orrery/v1', '/hello', [
		'methods' => 'POST',
		'callback' => 'orrery_mail_hello',
		'permission_callback' => 'orrery_mail_verify',
	]);
});

/** HMAC-SHA256 of "timestamp.body" with the shared secret; fresh, unseen, and constant-time compared. */
function orrery_mail_verify(WP_REST_Request $req) {
	$secret = get_option(ORRERY_MAIL_OPTION);
	$ts = $req->get_header('x_orrery_timestamp');
	$sig = $req->get_header('x_orrery_signature');
	if (!$secret || !$ts || !$sig || !ctype_digit($ts) || abs(time() - (int) $ts) > ORRERY_MAIL_WINDOW) return new WP_Error('orrery_unsigned', 'Unsigned or stale request.', ['status' => 401]);
	$expected = hash_hmac('sha256', $ts . '.' . $req->get_body(), $secret);
	if (!hash_equals($expected, strtolower($sig))) return new WP_Error('orrery_bad_signature', 'Bad signature.', ['status' => 401]);
	$seen = 'orrery_sig_' . substr($sig, 0, 40); // a captured request can't be replayed
	if (get_transient($seen)) return new WP_Error('orrery_replay', 'Already sent.', ['status' => 409]);
	set_transient($seen, 1, ORRERY_MAIL_WINDOW * 2);
	return true;
}

function orrery_mail_send(WP_REST_Request $req) {
	$m = json_decode($req->get_body(), true);
	$to = is_array($m['to'] ?? null) ? array_values(array_filter($m['to'], 'is_email')) : [];
	$subject = sanitize_text_field($m['subject'] ?? '');
	$text = (string) ($m['text'] ?? '');
	if (!$to || $subject === '' || $text === '' || count($to) > 5) return new WP_Error('orrery_bad_mail', 'Missing recipient, subject or text.', ['status' => 400]);

	$headers = ['Content-Type: text/plain; charset=UTF-8'];
	if (!empty($m['reply_to']) && is_email($m['reply_to'])) $headers[] = 'Reply-To: ' . $m['reply_to'];

	// Calendar invites travel as files; they are removed as soon as the message is handed off.
	$files = [];
	foreach (array_slice($m['attachments'] ?? [], 0, 2) as $a) {
		$name = sanitize_file_name($a['filename'] ?? '');
		$data = base64_decode($a['content'] ?? '', true);
		if (!preg_match('/\.ics$/', $name) || $data === false || strlen($data) > 65536) continue;
		$dir = trailingslashit(get_temp_dir()) . 'orrery-' . wp_generate_password(12, false);
		if (!wp_mkdir_p($dir)) continue;
		$path = $dir . '/' . $name;
		file_put_contents($path, $data);
		$files[] = $path;
	}
	$sent = wp_mail($to, $subject, $text, $headers, $files);
	foreach ($files as $path) { @unlink($path); @rmdir(dirname($path)); }
	return $sent ? ['sent' => true] : new WP_Error('orrery_not_sent', 'wp_mail could not send. Check the site\'s mail settings.', ['status' => 502]);
}

/** The address and name this site's mail goes out as, after any SMTP plugin has had its say. */
function orrery_mail_hello() {
	$host = wp_parse_url(home_url(), PHP_URL_HOST);
	return [
		'site' => home_url(),
		'from' => apply_filters('wp_mail_from', 'wordpress@' . preg_replace('/^www\./', '', (string) $host)),
		'from_name' => apply_filters('wp_mail_from_name', 'WordPress'),
	];
}

/* Settings, Orrery Mail: the secret to give Orrery, a test send, and a way to replace the secret. */
add_action('admin_menu', function () {
	add_options_page('Orrery Mail', 'Orrery Mail', 'manage_options', 'orrery-mail', 'orrery_mail_page');
});

function orrery_mail_page() {
	if (!current_user_can('manage_options')) return;
	$note = '';
	if (isset($_POST['orrery_action']) && check_admin_referer('orrery_mail')) {
		if ($_POST['orrery_action'] === 'rotate') { update_option(ORRERY_MAIL_OPTION, wp_generate_password(48, false), false); $note = 'New secret made. Enter it in Orrery; the old one stops working now.'; }
		if ($_POST['orrery_action'] === 'test') {
			$to = wp_get_current_user()->user_email;
			$note = wp_mail($to, 'Orrery Mail test', "This came from Orrery Mail on " . home_url() . " using this site's mail settings.") ? "Test sent to $to." : 'wp_mail could not send. Check your SMTP plugin or host mail settings.';
		}
	}
	$secret = get_option(ORRERY_MAIL_OPTION);
	if (!$secret) { $secret = wp_generate_password(48, false); add_option(ORRERY_MAIL_OPTION, $secret, '', false); }
	?>
	<div class="wrap">
		<h1>Orrery Mail</h1>
		<?php if ($note) : ?><div class="notice notice-info"><p><?php echo esc_html($note); ?></p></div><?php endif; ?>
		<p>Orrery sends your booking emails through this site, using whatever WordPress is set up to send mail with, so clients hear from your own address. For reliable delivery, use an SMTP plugin connected to your mailbox rather than the server's default mail.</p>
		<p>To connect: in Orrery, open Setup, Connections, Email, and enter <strong><?php echo esc_html(home_url()); ?></strong> and the shared secret below.</p>
		<table class="form-table" role="presentation">
			<tr><th scope="row">Endpoint</th><td><code><?php echo esc_html(rest_url('orrery/v1/mail')); ?></code></td></tr>
			<tr><th scope="row">Shared secret</th><td><input type="text" class="large-text code" readonly value="<?php echo esc_attr($secret); ?>" onclick="this.select()"><p class="description">Paste this into Orrery. Keep it private.</p></td></tr>
		</table>
		<form method="post" style="display:inline-block;margin-right:8px"><?php wp_nonce_field('orrery_mail'); ?><input type="hidden" name="orrery_action" value="test"><?php submit_button('Send a test email to me', 'secondary', 'submit', false); ?></form>
		<form method="post" style="display:inline-block" onsubmit="return confirm('Replace the secret? Orrery stops sending until it has the new one.')"><?php wp_nonce_field('orrery_mail'); ?><input type="hidden" name="orrery_action" value="rotate"><?php submit_button('Replace the secret', 'secondary', 'submit', false); ?></form>
	</div>
	<?php
}
