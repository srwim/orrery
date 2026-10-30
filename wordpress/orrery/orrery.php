<?php
/**
 * Plugin Name: Orrery
 * Description: Your Orrery booking page on this site (a shortcode and an optional floating Book button), and your booking emails sent from this site's own mail through wp_mail(), so clients hear from your address. Set it up under Settings, Orrery.
 * Version: 1.1.0
 * Author: Consolidated Technologies LLC (Orrery by Arok.AI)
 * License: GPL-2.0-or-later
 * Requires at least: 6.3
 * Requires PHP: 7.4
 */

if (!defined('ABSPATH')) exit;

const ORRERY_MAIL_OPTION = 'orrery_mail_secret';
const ORRERY_PAGE_OPTION = 'orrery_booking_url';   // e.g. https://orrery.arok.ai/b/your-business
const ORRERY_FLOAT_OPTION = 'orrery_float_button'; // '1' shows a Book button on every page
const ORRERY_MAIL_WINDOW = 300; // seconds a signed request stays valid

/* Booking page: [orrery] puts the booking widget in a page; [orrery button] a floating Book button. */
function orrery_booking_url() {
	$u = (string) get_option(ORRERY_PAGE_OPTION, '');
	return preg_match('#^https://[a-z0-9.-]+/b/[a-z0-9-]+/?$#i', $u) ? untrailingslashit($u) : '';
}
function orrery_embed($kind, $label) {
	$u = orrery_booking_url();
	if (!$u) return current_user_can('manage_options') ? '<p><em>Orrery: add your booking page address under Settings, Orrery.</em></p>' : '';
	$p = wp_parse_url($u);
	wp_enqueue_script('orrery-embed', $p['scheme'] . '://' . $p['host'] . '/embed.js', [], null, ['strategy' => 'defer', 'in_footer' => true]);
	return '<a href="' . esc_url($u) . '" data-orrery' . ($kind === 'button' ? '="button"' : '') . '>' . esc_html($label) . '</a>';
}
add_shortcode('orrery', function ($atts) {
	$atts = shortcode_atts(['label' => '', 0 => ''], $atts, 'orrery');
	$button = $atts[0] === 'button';
	return orrery_embed($button ? 'button' : 'inline', $atts['label'] !== '' ? $atts['label'] : ($button ? 'Book' : 'Book online'));
});
add_action('wp_footer', function () {
	if (get_option(ORRERY_FLOAT_OPTION) === '1' && !is_admin()) echo orrery_embed('button', 'Book'); // phpcs:ignore WordPress.Security.EscapeOutput -- escaped in orrery_embed
}, 5);

/* Booking emails: Orrery signs each request; the message goes out through this site's wp_mail(). */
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

/* Settings, Orrery: booking page address and Book button, the secret to give Orrery, a test send, and replacing the secret. */
add_action('admin_menu', function () {
	add_options_page('Orrery', 'Orrery', 'manage_options', 'orrery', 'orrery_mail_page');
});
add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($links) {
	array_unshift($links, '<a href="' . esc_url(admin_url('options-general.php?page=orrery')) . '">Settings</a>');
	return $links;
});

function orrery_mail_page() {
	if (!current_user_can('manage_options')) return;
	$note = '';
	if (isset($_POST['orrery_action']) && check_admin_referer('orrery_mail')) {
		if ($_POST['orrery_action'] === 'page') {
			$u = esc_url_raw(trim(wp_unslash($_POST['booking_url'] ?? '')));
			update_option(ORRERY_PAGE_OPTION, $u, false);
			update_option(ORRERY_FLOAT_OPTION, empty($_POST['float']) ? '0' : '1', true);
			$note = orrery_booking_url() || $u === '' ? 'Saved.' : 'That doesn\'t look like an Orrery booking page address. It looks like https://orrery.arok.ai/b/your-business.';
		}
		if ($_POST['orrery_action'] === 'rotate') { update_option(ORRERY_MAIL_OPTION, wp_generate_password(48, false), false); $note = 'New secret made. Enter it in Orrery; the old one stops working now.'; }
		if ($_POST['orrery_action'] === 'test') {
			$to = wp_get_current_user()->user_email;
			$note = wp_mail($to, 'Orrery test', "This came from the Orrery plugin on " . home_url() . " using this site's mail settings.") ? "Test sent to $to." : 'wp_mail could not send. Check your SMTP plugin or host mail settings.';
		}
	}
	$secret = get_option(ORRERY_MAIL_OPTION);
	if (!$secret) { $secret = wp_generate_password(48, false); add_option(ORRERY_MAIL_OPTION, $secret, '', false); }
	?>
	<div class="wrap">
		<h1>Orrery</h1>
		<?php if ($note) : ?><div class="notice notice-info"><p><?php echo esc_html($note); ?></p></div><?php endif; ?>

		<h2>Your booking page</h2>
		<form method="post"><?php wp_nonce_field('orrery_mail'); ?><input type="hidden" name="orrery_action" value="page">
		<table class="form-table" role="presentation">
			<tr><th scope="row"><label for="orrery-url">Booking page address</label></th><td><input id="orrery-url" name="booking_url" type="url" class="regular-text code" placeholder="https://orrery.arok.ai/b/your-business" value="<?php echo esc_attr(get_option(ORRERY_PAGE_OPTION, '')); ?>"><p class="description">Shown in Orrery under Setup, Booking page.</p></td></tr>
			<tr><th scope="row">Book button</th><td><label><input type="checkbox" name="float" value="1" <?php checked(get_option(ORRERY_FLOAT_OPTION), '1'); ?>> Show a floating Book button on every page</label><p class="description">Its label, colour and side are set in Orrery under Setup, Book button.</p></td></tr>
		</table>
		<?php submit_button('Save', 'primary', 'submit', false); ?></form>
		<p>To put booking on a page, add a Shortcode block with <code>[orrery]</code>. For a button in a particular spot, use <code>[orrery button]</code>.</p>

		<h2>Booking emails</h2>
		<p>Orrery sends your confirmations, reminders and changes through this site, using whatever WordPress already sends mail with, so clients hear from your own address. For reliable delivery, use an SMTP plugin connected to your mailbox rather than the server's default mail.</p>
		<p>To connect: in Orrery, open Setup, Connections, Email, and enter <strong><?php echo esc_html(home_url()); ?></strong> and the shared secret below.</p>
		<table class="form-table" role="presentation">
			<tr><th scope="row">Shared secret</th><td><input type="text" class="large-text code" readonly value="<?php echo esc_attr($secret); ?>" onclick="this.select()"><p class="description">Paste this into Orrery. Keep it private.</p></td></tr>
		</table>
		<form method="post" style="display:inline-block;margin-right:8px"><?php wp_nonce_field('orrery_mail'); ?><input type="hidden" name="orrery_action" value="test"><?php submit_button('Send a test email to me', 'secondary', 'submit', false); ?></form>
		<form method="post" style="display:inline-block" onsubmit="return confirm('Replace the secret? Orrery stops sending until it has the new one.')"><?php wp_nonce_field('orrery_mail'); ?><input type="hidden" name="orrery_action" value="rotate"><?php submit_button('Replace the secret', 'secondary', 'submit', false); ?></form>
	</div>
	<?php
}
