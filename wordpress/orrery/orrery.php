<?php
/**
 * Plugin Name: Orrery
 * Description: Your Orrery booking page on this site (a booking form, Book buttons and an optional floating button), members-only content, your booking emails sent from this site's own mail, and a quick way into the Orrery app where you run your bookings and clients.
 * Version: 1.4.1
 * Author: Consolidated Technologies LLC (Orrery by Arok.AI)
 * Author URI: https://arok.ai/
 * Plugin URI: https://arok.ai/orrery/
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: orrery
 * Requires at least: 6.3
 * Requires PHP: 7.4
 */

if (!defined('ABSPATH')) exit;

const ORRERY_MAIL_OPTION = 'orrery_mail_secret';
const ORRERY_PAGE_OPTION = 'orrery_booking_url';   // e.g. https://orrery.arok.ai/b/your-business
const ORRERY_FLOAT_OPTION = 'orrery_float_button'; // '0' off, '1' every page, 'skip' every page without the booking form
const ORRERY_STATUS_OPTION = 'orrery_status';      // connected_at, business, last_sent, last_error, last_error_at (no client details)
const ORRERY_MAIL_WINDOW = 300; // seconds a signed request stays valid
const ORRERY_DEFAULT_ORIGIN = 'https://orrery.arok.ai';
const ORRERY_VERSION = '1.4.1';
const ORRERY_MEMBER_COOKIE = 'orrery_member';

/* Where things live. Everything about services, prices, hours, staff and payments is managed in the Orrery app. */
/**
 * The one host this site loads Orrery's script from and talks to. It is fixed: https://orrery.arok.ai, or, for a
 * self-hosted Orrery, what the site's administrator defines in wp-config.php as ORRERY_ORIGIN. Nothing received over
 * the network (the signed hello included) and nothing saved in the database can change it.
 */
function orrery_origin() {
	$o = defined('ORRERY_ORIGIN') ? untrailingslashit((string) constant('ORRERY_ORIGIN')) : ORRERY_DEFAULT_ORIGIN;
	return preg_match('#^https://[a-z0-9.-]+(:[0-9]{1,5})?$#i', $o) ? strtolower($o) : ORRERY_DEFAULT_ORIGIN;
}
/** The booking page, only when it is on that host: https://orrery.arok.ai/b/your-business. */
function orrery_page_ok($u) {
	return (bool) preg_match('#^' . preg_quote(orrery_origin(), '#') . '/b/[a-z0-9-]+/?$#i', (string) $u);
}
function orrery_booking_url() {
	$u = (string) get_option(ORRERY_PAGE_OPTION, '');
	return orrery_page_ok($u) ? untrailingslashit($u) : '';
}
function orrery_slug() {
	return preg_match('#/b/([a-z0-9-]+)$#i', orrery_booking_url(), $m) ? $m[1] : '';
}
function orrery_app($path = '') { return orrery_origin() . '/app' . $path; }
function orrery_status() { $s = get_option(ORRERY_STATUS_OPTION, []); return is_array($s) ? $s : []; }
function orrery_set_status(array $changes) { update_option(ORRERY_STATUS_OPTION, array_merge(orrery_status(), $changes), false); }

/** The booking page's public settings, as the booking form sees them: name, whether it's live, its tabs. Cached 5 minutes. */
function orrery_config($fresh = false) {
	$slug = orrery_slug();
	if (!$slug) return null;
	$key = 'orrery_cfg_' . md5(orrery_booking_url());
	if (!$fresh && ($c = get_transient($key)) !== false) return $c ?: null;
	$r = wp_remote_get(orrery_origin() . '/v1/' . $slug . '/config', ['timeout' => 6]);
	$c = !is_wp_error($r) && wp_remote_retrieve_response_code($r) === 200 ? json_decode(wp_remote_retrieve_body($r), true) : null;
	set_transient($key, is_array($c) ? $c : 0, 5 * MINUTE_IN_SECONDS);
	return is_array($c) ? $c : null;
}

/* Booking on the site: [orrery] for the booking form, [orrery button] for a Book button, tab="Yoga" to start on a tab. */
$GLOBALS['orrery_has_form'] = false;
function orrery_embed($kind, $label, $tab = '') {
	$u = orrery_booking_url();
	if (!$u) return current_user_can('manage_options') ? '<p><em>Orrery: connect your booking page on the Orrery page in your WordPress menu.</em></p>' : '';
	// The service's own script; the version tag only marks which plugin asked, Orrery keeps it fresh (5-minute cache).
	wp_enqueue_script('orrery-embed', orrery_origin() . '/embed.js', [], ORRERY_VERSION, ['strategy' => 'defer', 'in_footer' => true]);
	if ($kind === 'inline') $GLOBALS['orrery_has_form'] = true;
	$tab = sanitize_text_field($tab);
	return '<a href="' . esc_url($u) . '" data-orrery' . ($kind === 'button' ? '="button"' : '') . ($tab !== '' ? ' data-tab="' . esc_attr($tab) . '"' : '') . '>' . esc_html($label) . '</a>';
}
add_shortcode('orrery', function ($atts) {
	$atts = shortcode_atts(['label' => '', 'tab' => '', 0 => ''], $atts, 'orrery');
	$button = $atts[0] === 'button';
	return orrery_embed($button ? 'button' : 'inline', $atts['label'] !== '' ? $atts['label'] : ($button ? 'Book' : 'Book online'), $atts['tab']);
});
add_action('wp_footer', function () {
	$f = get_option(ORRERY_FLOAT_OPTION, '0');
	if (is_admin() || $f === '0' || ($f === 'skip' && $GLOBALS['orrery_has_form'])) return;
	// The floating button's fallback link: in the corner until Orrery's script replaces it with the button (data-float).
	echo str_replace('<a ', '<a data-float style="position:fixed;right:16px;bottom:16px;z-index:9999" ', orrery_embed('button', 'Book')); // phpcs:ignore WordPress.Security.EscapeOutput -- escaped in orrery_embed
}, 5);

/*
 * Members-only content: [orrery_access plans="Laboratory, Corporate"]...[/orrery_access] (no plans: any membership).
 * A member signs in on the block with the member code and email from their welcome email. Orrery confirms the membership,
 * and this site remembers it in a signed cookie for 30 days, checking with Orrery again every 12 hours. Without a current
 * membership on one of the plans, the content inside is never sent, and pages with the block are never cached.
 */
function orrery_member() {
	$raw = isset($_COOKIE[ORRERY_MEMBER_COOKIE]) ? sanitize_text_field(wp_unslash($_COOKIE[ORRERY_MEMBER_COOKIE])) : '';
	$parts = explode('.', $raw);
	if (count($parts) !== 2 || !ctype_xdigit($parts[0]) || !hash_equals(hash_hmac('sha256', $parts[0], wp_salt('auth')), $parts[1])) return null;
	$m = json_decode((string) hex2bin($parts[0]), true);
	return is_array($m) && !empty($m['plan']) && !empty($m['code']) ? $m : null;
}
/** Ask Orrery: the membership's details, null when there is none for this code and email, false when Orrery can't be reached. */
function orrery_member_check($code, $email) {
	$slug = orrery_slug();
	if (!$slug || !$code || !$email) return null;
	$r = wp_remote_get(orrery_origin() . '/v1/' . $slug . '/member?' . http_build_query(['code' => $code, 'email' => $email]), ['timeout' => 6]);
	if (is_wp_error($r)) return false;
	$status = wp_remote_retrieve_response_code($r);
	if ($status === 404) return null;
	$d = $status === 200 ? json_decode(wp_remote_retrieve_body($r), true) : null;
	return is_array($d) && !empty($d['plan']) ? $d : false;
}
function orrery_member_remember($m) {
	$opts = ['path' => COOKIEPATH ? COOKIEPATH : '/', 'secure' => is_ssl(), 'httponly' => true, 'samesite' => 'Lax'];
	if (!$m) {
		setcookie(ORRERY_MEMBER_COOKIE, '', ['expires' => time() - HOUR_IN_SECONDS] + $opts);
		unset($_COOKIE[ORRERY_MEMBER_COOKIE]);
		return;
	}
	$p = bin2hex(wp_json_encode($m));
	$v = $p . '.' . hash_hmac('sha256', $p, wp_salt('auth'));
	setcookie(ORRERY_MEMBER_COOKIE, $v, ['expires' => time() + 30 * DAY_IN_SECONDS] + $opts);
	$_COOKIE[ORRERY_MEMBER_COOKIE] = $v;
}
/** Signing in or out from a members-only block. Returns where to go next (the same page), or '' when it isn't one. */
function orrery_member_post() {
	if (!isset($_POST['orrery_member_action'], $_POST['_orrery_member'])) return '';
	$back = wp_get_referer() ? wp_get_referer() : home_url('/');
	$back = remove_query_arg('orrery_member', $back);
	if (!wp_verify_nonce(sanitize_key(wp_unslash($_POST['_orrery_member'])), 'orrery_member')) return add_query_arg('orrery_member', 'expired', $back);
	if (sanitize_key(wp_unslash($_POST['orrery_member_action'])) === 'out') { orrery_member_remember(null); return $back; }
	$code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', sanitize_text_field(wp_unslash($_POST['orrery_code'] ?? ''))));
	$email = strtolower(sanitize_email(wp_unslash($_POST['orrery_email'] ?? '')));
	$m = orrery_member_check($code, $email);
	if (!is_array($m)) return add_query_arg('orrery_member', $m === false ? 'later' : 'no', $back);
	orrery_member_remember(['code' => $code, 'email' => $email, 'plan' => sanitize_text_field($m['plan']), 'at' => time()]);
	return $back;
}
/** Before the page is sent: handle sign-in, keep pages with the block out of caches, and re-check an old sign-in. */
function orrery_member_page() {
	$to = orrery_member_post();
	if ($to) { wp_safe_redirect($to); exit; }
	$post = is_singular() ? get_post() : null;
	if (!$post || !has_shortcode($post->post_content, 'orrery_access')) return;
	if (!defined('DONOTCACHEPAGE')) define('DONOTCACHEPAGE', true);
	nocache_headers();
	$m = orrery_member();
	if ($m && time() - (int) ($m['at'] ?? 0) > 12 * HOUR_IN_SECONDS) {
		$now = orrery_member_check($m['code'], $m['email']);
		if (is_array($now)) orrery_member_remember(array_merge($m, ['plan' => sanitize_text_field($now['plan']), 'at' => time()]));
		elseif ($now === null) orrery_member_remember(null); // ended; when Orrery can't be reached, the last answer stands
	}
}
add_action('template_redirect', 'orrery_member_page');
add_shortcode('orrery_access', function ($atts, $content = '') {
	$atts = shortcode_atts(['plans' => ''], $atts, 'orrery_access');
	if (!defined('DONOTCACHEPAGE')) define('DONOTCACHEPAGE', true);
	$plans = array_values(array_filter(array_map('trim', explode(',', sanitize_text_field($atts['plans'])))));
	$m = orrery_member();
	if ($m && (!$plans || in_array(strtolower($m['plan']), array_map('strtolower', $plans), true))) return do_shortcode($content);
	return orrery_gate($plans, $m);
});
/** What a visitor without access sees: who it's for, and a way in. */
function orrery_gate($plans, $m) {
	$for = $plans ? ' for ' . implode(', ', $plans) . ' members' : ' for members';
	$why = isset($_GET['orrery_member']) ? sanitize_key(wp_unslash($_GET['orrery_member'])) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only picks a message
	$said = ['no' => "That code and email don't match a current membership. Check your welcome email.", 'later' => "We couldn't check your membership just now. Try again in a minute.", 'expired' => 'That form had expired. Try again.'];
	$nonce = wp_nonce_field('orrery_member', '_orrery_member', false, false);
	$box = 'style="padding:24px;border:1px solid currentColor;border-radius:8px;display:grid;gap:14px"';
	// The theme's own button style (block themes style .wp-element-button), and fields that take the theme's font.
	$field = 'style="display:block;box-sizing:border-box;width:100%;margin-top:6px;padding:10px 12px;font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px"';
	$button = 'class="wp-element-button" style="justify-self:start;cursor:pointer"';
	if ($m) {
		return '<div class="orrery-gate" ' . $box . '><p style="margin:0"><strong>This is' . esc_html($for) . '.</strong> You\'re signed in with a ' . esc_html($m['plan']) . ' membership, which doesn\'t include it.</p>'
			. '<form method="post" style="margin:0">' . $nonce . '<input type="hidden" name="orrery_member_action" value="out"><button type="submit" ' . $button . '>Sign out</button></form></div>';
	}
	$join = orrery_booking_url();
	return '<div class="orrery-gate" ' . $box . '><p style="margin:0"><strong>Members only.</strong> This is' . esc_html($for) . '. Sign in with the member code and email from your welcome email.</p>'
		. ($why && isset($said[$why]) ? '<p role="alert" style="margin:0">' . esc_html($said[$why]) . '</p>' : '')
		. '<form method="post" style="margin:0;display:grid;gap:12px;max-width:420px">' . $nonce . '<input type="hidden" name="orrery_member_action" value="in">'
		. '<label>Member code<input name="orrery_code" autocomplete="off" autocapitalize="characters" required maxlength="20" ' . $field . '></label>'
		. '<label>Email<input name="orrery_email" type="email" autocomplete="email" required maxlength="200" ' . $field . '></label>'
		. '<button type="submit" ' . $button . '>Sign in</button></form>'
		. ($join ? '<p style="margin:0">Not a member yet? <a href="' . esc_url($join) . '">Become a member</a>.</p>' : '') . '</div>';
}

/* Booking emails: Orrery signs each request; the message goes out through this site's wp_mail(). */
register_activation_hook(__FILE__, function () {
	if (!get_option(ORRERY_MAIL_OPTION)) add_option(ORRERY_MAIL_OPTION, wp_generate_password(48, false), '', false);
});
register_uninstall_hook(__FILE__, 'orrery_uninstall');
function orrery_uninstall() {
	global $wpdb;
	foreach ([ORRERY_MAIL_OPTION, ORRERY_PAGE_OPTION, ORRERY_FLOAT_OPTION, ORRERY_STATUS_OPTION] as $o) delete_option($o);
	$wpdb->query($wpdb->prepare("DELETE FROM {$wpdb->options} WHERE option_name LIKE %s", $wpdb->esc_like('orrery_seen_') . '%')); // phpcs:ignore WordPress.DB.DirectDatabaseQuery -- the used-signature rows orrery_claim() keeps
}

add_action('rest_api_init', function () {
	register_rest_route('orrery/v1', '/mail', ['methods' => 'POST', 'callback' => 'orrery_mail_send', 'permission_callback' => 'orrery_mail_verify']);
	// Orrery calls this when the business connects the site: it checks the secret, learns the sending address,
	// and tells this site which booking page it belongs to, so nothing else needs typing in.
	register_rest_route('orrery/v1', '/hello', ['methods' => 'POST', 'callback' => 'orrery_mail_hello', 'permission_callback' => 'orrery_mail_verify']);
});

/** HMAC-SHA256 of "timestamp.body" with the shared secret; fresh, unseen, and constant-time compared. */
function orrery_mail_verify(WP_REST_Request $req) {
	$secret = get_option(ORRERY_MAIL_OPTION);
	$ts = $req->get_header('x_orrery_timestamp');
	$sig = strtolower((string) $req->get_header('x_orrery_signature')); // one case from here on: the check and the replay key agree
	if (!$secret || !$ts || !ctype_digit($ts) || abs(time() - (int) $ts) > ORRERY_MAIL_WINDOW || strlen($sig) !== 64 || !ctype_xdigit($sig)) return new WP_Error('orrery_unsigned', 'Unsigned or stale request.', ['status' => 401]);
	$expected = hash_hmac('sha256', $ts . '.' . $req->get_body(), $secret);
	if (!hash_equals($expected, $sig)) return new WP_Error('orrery_bad_signature', 'Bad signature.', ['status' => 401]);
	if (!orrery_claim($sig)) return new WP_Error('orrery_replay', 'Already sent.', ['status' => 409]);
	return true;
}

/**
 * Records a signature as used, once. The database's unique option name decides: of two copies of the same request
 * arriving together, exactly one inserts the row and goes on; the other is refused. (A transient's read, then write,
 * would let both through.) Rows older than twice the signing window are cleared as new ones arrive.
 */
function orrery_claim($sig) {
	global $wpdb;
	// phpcs:disable WordPress.DB.DirectDatabaseQuery -- an atomic insert is the point; options have no API for one, and nothing here is cached
	$wpdb->query($wpdb->prepare("DELETE FROM {$wpdb->options} WHERE option_name LIKE %s AND option_value < %d", $wpdb->esc_like('orrery_seen_') . '%', time() - ORRERY_MAIL_WINDOW * 2));
	$won = $wpdb->query($wpdb->prepare("INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')", 'orrery_seen_' . $sig, (string) time()));
	// phpcs:enable
	return $won === 1;
}

function orrery_mail_send(WP_REST_Request $req) {
	$m = json_decode($req->get_body(), true);
	$to = is_array($m['to'] ?? null) ? array_values(array_filter($m['to'], 'is_email')) : [];
	$subject = sanitize_text_field($m['subject'] ?? '');
	$text = (string) ($m['text'] ?? '');
	if (!$to || $subject === '' || $text === '' || count($to) > 5) return new WP_Error('orrery_bad_mail', 'Missing recipient, subject or text.', ['status' => 400]);

	$headers = ['Content-Type: text/plain; charset=UTF-8'];
	if (!empty($m['reply_to']) && is_email($m['reply_to'])) $headers[] = 'Reply-To: ' . $m['reply_to'];
	// Marketing email: one-click unsubscribe in mail apps. Only Orrery's own unsubscribe page is accepted.
	$unsub = isset($m['list_unsubscribe']) ? (string) $m['list_unsubscribe'] : '';
	if ($unsub !== '' && strpos($unsub, orrery_origin() . '/u/') === 0 && preg_match('#^https://[^\s<>]+$#', $unsub)) {
		$headers[] = 'List-Unsubscribe: <' . $unsub . '>';
		$headers[] = 'List-Unsubscribe-Post: List-Unsubscribe=One-Click';
	}

	// Calendar invites travel as files (so every mail plugin attaches them); they're removed as soon as the message is handed off.
	$files = []; $dirs = [];
	$fs = orrery_fs();
	foreach ($fs ? array_slice($m['attachments'] ?? [], 0, 2) : [] as $a) {
		$name = sanitize_file_name($a['filename'] ?? '');
		$data = base64_decode($a['content'] ?? '', true);
		if (!preg_match('/\.ics$/', $name) || $data === false || strlen($data) > 65536) continue;
		$dir = trailingslashit(get_temp_dir()) . 'orrery-' . wp_generate_password(12, false);
		if (!wp_mkdir_p($dir)) continue;
		$dirs[] = $dir;
		if ($fs->put_contents($dir . '/' . $name, $data, FS_CHMOD_FILE)) $files[] = $dir . '/' . $name;
	}
	$err = '';
	$catch = function ($e) use (&$err) { $err = $e->get_error_message(); };
	add_action('wp_mail_failed', $catch);
	$sent = wp_mail($to, $subject, $text, $headers, $files);
	remove_action('wp_mail_failed', $catch);
	foreach ($dirs as $dir) $fs->delete($dir, true);
	// Only times and the mail system's own error are kept, never who the message was for.
	orrery_set_status($sent ? ['last_sent' => time(), 'last_error' => ''] : ['last_error' => substr(wp_strip_all_tags($err ?: 'wp_mail returned false'), 0, 200), 'last_error_at' => time()]);
	return $sent ? ['sent' => true] : new WP_Error('orrery_not_sent', 'wp_mail could not send. Check the site\'s mail settings.', ['status' => 502]);
}

/** The address and name this site's mail goes out as, after any SMTP plugin has had its say. */
function orrery_mail_hello(WP_REST_Request $req) {
	$info = json_decode($req->get_body(), true);
	$info = is_array($info) ? $info : [];
	$booking = esc_url_raw((string) ($info['booking'] ?? ''));
	// Only a page on this site's Orrery host (orrery_origin) is kept: the request is signed with the mail secret, and that
	// secret must never decide where the site's scripts come from.
	if (orrery_page_ok($booking)) update_option(ORRERY_PAGE_OPTION, untrailingslashit($booking), true);
	orrery_set_status(['connected_at' => time(), 'business' => sanitize_text_field((string) ($info['name'] ?? ''))]);
	$host = wp_parse_url(home_url(), PHP_URL_HOST);
	return [
		'site' => home_url(),
		// Core's own mail filters, read (not added) to report the address this site sends from.
		'from' => apply_filters('wp_mail_from', 'wordpress@' . preg_replace('/^www\./', '', (string) $host)), // phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound
		'from_name' => apply_filters('wp_mail_from_name', 'WordPress'), // phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound
		'plugin' => ORRERY_VERSION,
	];
}

/** WordPress's filesystem API, for the invite files. Null where it would need FTP details (invites are then left off). */
function orrery_fs() {
	global $wp_filesystem;
	if (!function_exists('WP_Filesystem')) require_once ABSPATH . 'wp-admin/includes/file.php';
	return (get_filesystem_method() === 'direct' && WP_Filesystem()) ? $wp_filesystem : null;
}

/* Admin: an Orrery menu, a Dashboard box and toolbar links that lead to the app; the page that connects this site. */
add_action('admin_menu', function () {
	add_menu_page('Orrery', 'Orrery', 'manage_options', 'orrery', 'orrery_admin_page', 'dashicons-calendar-alt', 58);
});
add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($links) {
	array_unshift($links, '<a href="' . esc_url(admin_url('admin.php?page=orrery')) . '">Settings</a>', '<a href="' . esc_url(orrery_app()) . '" target="_blank" rel="noopener">Open the Orrery app</a>');
	return $links;
});
add_action('admin_bar_menu', function ($bar) {
	if (!current_user_can('manage_options')) return;
	$bar->add_node(['id' => 'orrery', 'title' => '<span class="ab-icon dashicons dashicons-calendar-alt" style="top:2px"></span>Orrery', 'href' => orrery_app(), 'meta' => ['target' => '_blank', 'title' => 'Open the Orrery app']]);
	foreach ([['orrery-today', 'Today\'s bookings', orrery_app()], ['orrery-clients', 'Clients', orrery_app('/clients')], ['orrery-setup', 'Services, hours and prices', orrery_app('/page#tab=menu')], ['orrery-page', 'Your booking page', orrery_booking_url()], ['orrery-wp', 'Connect this site', admin_url('admin.php?page=orrery')]] as $n) {
		if ($n[2]) $bar->add_node(['parent' => 'orrery', 'id' => $n[0], 'title' => esc_html($n[1]), 'href' => $n[2], 'meta' => $n[0] === 'orrery-wp' ? [] : ['target' => '_blank']]);
	}
}, 80);
add_action('wp_dashboard_setup', function () {
	if (current_user_can('manage_options')) wp_add_dashboard_widget('orrery', 'Orrery', 'orrery_dashboard_box');
});
add_action('admin_notices', function () {
	$screen = get_current_screen();
	if (!current_user_can('manage_options') || !$screen || !in_array($screen->id, ['dashboard', 'plugins'], true)) return;
	if (orrery_booking_url() && !empty(orrery_status()['connected_at'])) return;
	echo '<div class="notice notice-info"><p><strong>Orrery is installed.</strong> Connect it to your Orrery account to put booking on this site and send booking emails from it. <a href="' . esc_url(admin_url('admin.php?page=orrery')) . '">Finish connecting</a></p></div>';
});

function orrery_when($ts) {
	return $ts ? sprintf('%s ago', human_time_diff((int) $ts, time())) : '';
}

add_action('save_post', function () { delete_transient('orrery_shortcode_used'); });
/** Whether any published page or post holds the shortcode. Asked on the Orrery admin page and Dashboard only; cached ten minutes. */
function orrery_shortcode_used() {
	$used = get_transient('orrery_shortcode_used');
	if ($used === false) {
		$q = new WP_Query(['post_type' => 'any', 'post_status' => 'publish', 's' => '[orrery', 'posts_per_page' => 1, 'fields' => 'ids', 'no_found_rows' => true]);
		$used = $q->have_posts() ? 'yes' : 'no';
		set_transient('orrery_shortcode_used', $used, 10 * MINUTE_IN_SECONDS);
	}
	return $used === 'yes';
}

/** What's done and what's left, shared by the Orrery page and the Dashboard box. */
function orrery_steps() {
	$s = orrery_status();
	$cfg = orrery_config();
	$placed = get_option(ORRERY_FLOAT_OPTION, '0') !== '0' || orrery_shortcode_used();
	return [
		['done' => !empty($s['connected_at']), 'text' => 'Connect this site to your Orrery account', 'detail' => !empty($s['connected_at']) ? 'Connected ' . orrery_when($s['connected_at']) . ($s['business'] ?? '' ? ' to ' . $s['business'] : '') . '.' : 'Sign in to the Orrery app (or create your account there), then use Connect under Booking emails below.'],
		['done' => (bool) ($cfg['ready'] ?? false), 'text' => 'Finish setting up in the app', 'detail' => $cfg ? (!empty($cfg['ready']) ? $cfg['name'] . ' is taking bookings.' : $cfg['name'] . ' isn\'t taking bookings yet. Today in the app lists what\'s left: usually services, hours and payments.') : 'Once connected, this shows whether your booking page is live.'],
		['done' => $placed, 'text' => 'Put booking on your site', 'detail' => $placed ? 'Booking is on your site.' : 'Add the booking form to a page, or turn on the floating Book button, below.'],
	];
}

function orrery_dashboard_box() {
	$s = orrery_status();
	echo '<p><a class="button button-primary" href="' . esc_url(orrery_app()) . '" target="_blank" rel="noopener">Open the Orrery app</a> <a class="button" href="' . esc_url(orrery_app('/setup')) . '" target="_blank" rel="noopener">Setup</a></p><ul style="margin:0">';
	foreach (orrery_steps() as $st) echo '<li>' . ($st['done'] ? '<span class="dashicons dashicons-yes-alt" style="color:#008a20"></span> ' : '<span class="dashicons dashicons-marker" style="color:#996800"></span> ') . esc_html($st['done'] ? $st['detail'] : $st['text']) . '</li>';
	echo '</ul>';
	if (!empty($s['last_error'])) echo '<p style="color:#b32d2e">The last booking email could not be sent (' . esc_html(orrery_when($s['last_error_at'])) . '). <a href="' . esc_url(admin_url('admin.php?page=orrery#orrery-email')) . '">Check email</a></p>';
	echo '<p class="description">Bookings, services, prices, staff and payments are managed in the Orrery app. <a href="' . esc_url(admin_url('admin.php?page=orrery')) . '">This site\'s Orrery settings</a></p>';
}

add_action('admin_enqueue_scripts', function ($hook) {
	if ($hook !== 'toplevel_page_orrery') return;
	wp_register_style('orrery-admin', false, [], ORRERY_VERSION);
	wp_enqueue_style('orrery-admin');
	wp_add_inline_style('orrery-admin', '
.orrery-admin .card{max-width:none;padding:16px 20px;margin-top:16px}
.orrery-admin .orrery-hero{display:flex;flex-wrap:wrap;gap:16px 32px;align-items:center;justify-content:space-between;border-left:4px solid #2271b1}
.orrery-admin .orrery-hero h2{margin:0 0 6px}
.orrery-admin .orrery-links a{margin-right:14px;display:inline-block}
.orrery-admin .orrery-steps{margin:0;list-style:none}
.orrery-admin .orrery-steps li{display:grid;grid-template-columns:24px 1fr;gap:2px 8px;margin-bottom:10px}
.orrery-admin .orrery-steps .description{grid-column:2}
.orrery-admin .orrery-code{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.orrery-admin .orrery-code code{padding:6px 10px;font-size:13px}
');
	wp_register_script('orrery-admin', false, [], ORRERY_VERSION, true);
	wp_enqueue_script('orrery-admin');
	wp_add_inline_script('orrery-admin', <<<'JS'
		(function () {
			var code = document.getElementById('orrery-shortcode'), tab = document.getElementById('orrery-tab'), label = document.getElementById('orrery-label');
			function q(v) { return '"' + v.replace(/["\]\[]/g, '') + '"'; }
			function build() {
				var kind = document.querySelector('input[name="orrery-kind"]:checked').value, t = tab.value, l = label.value.trim();
				code.textContent = '[orrery' + (kind ? ' button' : '') + (t ? ' tab=' + q(t) : '') + (l ? ' label=' + q(l) : '') + ']';
			}
			document.querySelectorAll('input[name="orrery-kind"]').forEach(function (r) { r.addEventListener('change', build); });
			tab.addEventListener('change', build); label.addEventListener('input', build);
			document.querySelectorAll('form[data-confirm]').forEach(function (f) { f.addEventListener('submit', function (e) { if (!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); }); });
			document.querySelectorAll('[data-copy]').forEach(function (b) {
				b.addEventListener('click', function () {
					var el = document.getElementById(b.getAttribute('data-copy')), text = el.value !== undefined ? el.value : el.textContent;
					navigator.clipboard.writeText(text).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1500); });
				});
			});
		})();
JS
	);
});

function orrery_admin_page() {
	if (!current_user_can('manage_options')) return;
	$note = '';
	if (isset($_POST['orrery_action']) && check_admin_referer('orrery_admin')) {
		$a = sanitize_key(wp_unslash($_POST['orrery_action']));
		if ($a === 'page') {
			$u = trim(esc_url_raw(wp_unslash($_POST['booking_url'] ?? '')));
			$f = sanitize_key(wp_unslash($_POST['float'] ?? '0'));
			if ($u === '' || orrery_page_ok($u)) update_option(ORRERY_PAGE_OPTION, untrailingslashit($u), true);
			update_option(ORRERY_FLOAT_OPTION, in_array($f, ['0', '1', 'skip'], true) ? $f : '0', true);
			$note = $u === '' || orrery_page_ok($u) ? 'Saved.' : sprintf('That isn\'t a booking page on %1$s. It looks like %1$s/b/your-business. Running your own Orrery? Add define(\'ORRERY_ORIGIN\', \'https://your-orrery-host\'); to wp-config.php.', orrery_origin());
			orrery_config(true);
		}
		if ($a === 'refresh') { orrery_config(true); $note = 'Checked with Orrery.'; }
		if ($a === 'rotate') { update_option(ORRERY_MAIL_OPTION, wp_generate_password(48, false), false); orrery_set_status(['connected_at' => 0]); $note = 'New secret made. Connect again in the Orrery app with it; booking emails stop until you do.'; }
		if ($a === 'test') {
			$to = wp_get_current_user()->user_email;
			$note = wp_mail($to, 'Orrery test', "This came from the Orrery plugin on " . home_url() . " using this site's mail settings.") ? "Test sent to $to. If it doesn't arrive in a few minutes, check spam, then your SMTP plugin." : 'wp_mail could not send. Check your SMTP plugin or host mail settings.';
		}
	}
	$secret = get_option(ORRERY_MAIL_OPTION);
	if (!$secret) { $secret = wp_generate_password(48, false); add_option(ORRERY_MAIL_OPTION, $secret, '', false); }
	$s = orrery_status();
	$cfg = orrery_config();
	$float = get_option(ORRERY_FLOAT_OPTION, '0');
	$connect = orrery_app('/setup?site=' . rawurlencode(home_url()));
	$tabs = array_map(function ($c) { return (string) ($c['name'] ?? ''); }, (array) ($cfg['categories'] ?? []));
	$links = [['Today', ''], ['Clients', '/clients'], ['Services and prices', '/page#tab=menu'], ['Hours', '/setup#hours'], ['Team', '/setup#team'], ['Your brand', '/page#tab=look'], ['Book button', '/page#tab=button']]; // services, brand and button live in the app's page editor since Orrery 0.15
	?>
	<div class="wrap orrery-admin">
		<h1>Orrery</h1>
		<?php if ($note) : ?><div class="notice notice-info is-dismissible"><p><?php echo esc_html($note); ?></p></div><?php endif; ?>

		<div class="card orrery-hero">
			<div>
				<h2>Run your bookings in the Orrery app</h2>
				<p style="margin:0;max-width:62ch">Services, prices, hours, staff, calendars, payments and how your booking page looks are all set in the app. This page connects this WordPress site to it: booking on your pages, and booking emails sent from your address.</p>
				<p class="orrery-links" style="margin:10px 0 0"><?php foreach ($links as $l) echo '<a href="' . esc_url(orrery_app($l[1])) . '" target="_blank" rel="noopener">' . esc_html($l[0]) . '</a>'; ?></p>
			</div>
			<div>
				<p style="margin:0 0 6px"><a class="button button-primary button-hero" href="<?php echo esc_url(orrery_app()); ?>" target="_blank" rel="noopener">Open the Orrery app</a></p>
				<p class="description" style="margin:0">No password: enter your email and Orrery sends a sign-in link.<br>New to Orrery? <a href="<?php echo esc_url(orrery_app('/login')); ?>" target="_blank" rel="noopener">Create your account</a> with your business name.</p>
			</div>
		</div>

		<div class="card">
			<h2 style="margin-top:0">Getting set up</h2>
			<ol class="orrery-steps">
				<?php foreach (orrery_steps() as $st) : ?>
					<li><span class="dashicons <?php echo $st['done'] ? 'dashicons-yes-alt' : 'dashicons-marker'; ?>" style="color:<?php echo $st['done'] ? '#008a20' : '#996800'; ?>"></span><strong><?php echo esc_html($st['text']); ?></strong><span class="description"><?php echo esc_html($st['detail']); ?></span></li>
				<?php endforeach; ?>
			</ol>
			<?php if (orrery_booking_url()) : ?><form method="post" style="margin:0"><?php wp_nonce_field('orrery_admin'); ?><input type="hidden" name="orrery_action" value="refresh"><?php submit_button('Check again', 'secondary small', 'submit', false); ?></form><?php endif; ?>
		</div>

		<div class="card">
			<h2 style="margin-top:0">Booking on your site</h2>
			<form method="post"><?php wp_nonce_field('orrery_admin'); ?><input type="hidden" name="orrery_action" value="page">
			<table class="form-table" role="presentation">
				<tr><th scope="row"><label for="orrery-url">Booking page address</label></th><td><input id="orrery-url" name="booking_url" type="url" class="regular-text code" placeholder="https://orrery.arok.ai/b/your-business" value="<?php echo esc_attr(get_option(ORRERY_PAGE_OPTION, '')); ?>"><p class="description">Filled in for you when you connect below. It's also in the app under Setup, Page.<?php if (orrery_booking_url()) echo ' <a href="' . esc_url(orrery_booking_url()) . '" target="_blank" rel="noopener">See it</a>'; ?></p></td></tr>
				<tr><th scope="row"><label for="orrery-float">Floating Book button</label></th><td><select id="orrery-float" name="float">
					<option value="0" <?php selected($float, '0'); ?>>Off</option>
					<option value="1" <?php selected($float, '1'); ?>>On every page</option>
					<option value="skip" <?php selected($float, 'skip'); ?>>On every page except ones with the booking form</option>
				</select><p class="description">A button in the corner that opens booking in a side panel. Its label, colour, shape and corner are set in the app under <a href="<?php echo esc_url(orrery_app('/page#tab=button')); ?>" target="_blank" rel="noopener">Book button</a>.</p></td></tr>
			</table>
			<?php submit_button('Save', 'primary', 'submit', false); ?></form>

			<h3>Add booking to a page</h3>
			<p>Add a Shortcode block where booking should go, and paste in the code below.</p>
			<table class="form-table" role="presentation">
				<tr><th scope="row">Show</th><td><label><input type="radio" name="orrery-kind" value="" checked> The booking form, on the page</label><br><label><input type="radio" name="orrery-kind" value="button"> A Book button that opens booking in a side panel</label></td></tr>
				<tr><th scope="row"><label for="orrery-tab">Start on</label></th><td><select id="orrery-tab"><option value="">The first tab</option><?php foreach ($tabs as $t) echo '<option>' . esc_html($t) . '</option>'; ?></select><p class="description"><?php echo $tabs ? 'Useful on a page about one kind of service, such as your yoga page.' : 'Tabs you name in the app (Setup, Services) show here.'; ?></p></td></tr>
				<tr><th scope="row"><label for="orrery-label">Link text</label></th><td><input id="orrery-label" type="text" class="regular-text" placeholder="Book online"><p class="description">Shown for the button, and in place of the form if a visitor's browser blocks scripts.</p></td></tr>
				<tr><th scope="row">Code</th><td class="orrery-code"><code id="orrery-shortcode">[orrery]</code><button type="button" class="button" data-copy="orrery-shortcode">Copy</button></td></tr>
			</table>

			<h3>Members-only content</h3>
			<p style="max-width:72ch">Wrap anything in a page or post to show it only to members. Visitors without access see a sign-in box instead (member code and email from their welcome email) and a link to become a member; the content itself is never sent to them, and pages with it are kept out of page caches.</p>
			<?php $plan_names = array_map(function ($p) { return $p['name']; }, $cfg && !empty($cfg['plans']) ? $cfg['plans'] : []); ?>
			<p class="orrery-code"><code id="orrery-access">[orrery_access plans="<?php echo esc_html($plan_names ? implode(', ', array_slice($plan_names, -2)) : 'Your plan'); ?>"]Members-only content[/orrery_access]</code><button type="button" class="button" data-copy="orrery-access">Copy</button></p>
			<p class="description">List the memberships it's for by name<?php echo $plan_names ? ' (yours: ' . esc_html(implode(', ', $plan_names)) . ')' : ''; ?>, or leave out <code>plans</code> for any membership.</p>
		</div>

		<div class="card" id="orrery-email">
			<h2 style="margin-top:0">Booking emails</h2>
			<p style="max-width:72ch">Orrery sends confirmations, reminders and changes through this site, using whatever WordPress already sends mail with, so clients hear from your own address. For reliable delivery, use an SMTP plugin connected to your mailbox rather than the server's default mail.</p>
			<?php if (!empty($s['connected_at'])) : ?>
				<p><span class="dashicons dashicons-yes-alt" style="color:#008a20"></span> Connected <?php echo esc_html(orrery_when($s['connected_at'])); ?><?php if (!empty($s['last_sent'])) echo '. Last booking email sent ' . esc_html(orrery_when($s['last_sent'])); ?>.</p>
			<?php endif; ?>
			<?php if (!empty($s['last_error'])) : ?>
				<div class="notice notice-error inline"><p>The last booking email could not be sent, <?php echo esc_html(orrery_when($s['last_error_at'])); ?>: <?php echo esc_html($s['last_error'] ?? ''); ?>. Fix the site's mail, send yourself a test below, then resolve it under Needs review on Today in the app.</p></div>
			<?php endif; ?>
			<table class="form-table" role="presentation">
				<tr><th scope="row">1. Copy the secret</th><td class="orrery-code"><input id="orrery-secret" type="text" class="large-text code" readonly value="<?php echo esc_attr($secret); ?>" style="max-width:34em"><button type="button" class="button" data-copy="orrery-secret">Copy</button><p class="description" style="flex-basis:100%">It lets Orrery send mail through this site. Keep it private.</p></td></tr>
				<tr><th scope="row">2. Connect in the app</th><td><a class="button button-primary" href="<?php echo esc_url($connect); ?>" target="_blank" rel="noopener"><?php echo empty($s['connected_at']) ? 'Connect to Orrery' : 'Connect again'; ?></a><p class="description">Opens Setup, Email in the app with this site filled in (sign in first if asked). Paste the secret and press Connect; Orrery sends you a test email and fills in your booking page address here.</p></td></tr>
			</table>
			<form method="post" style="display:inline-block;margin-right:8px"><?php wp_nonce_field('orrery_admin'); ?><input type="hidden" name="orrery_action" value="test"><?php submit_button('Send a test email to me', 'secondary', 'submit', false); ?></form>
			<form method="post" style="display:inline-block" data-confirm="Replace the secret? Orrery stops sending until you connect again with the new one."><?php wp_nonce_field('orrery_admin'); ?><input type="hidden" name="orrery_action" value="rotate"><?php submit_button('Replace the secret', 'secondary', 'submit', false); ?></form>
		</div>

		<p class="description" style="margin-top:16px">Orrery plugin <?php echo esc_html(ORRERY_VERSION); ?>. <a href="https://arok.ai/orrery/" target="_blank" rel="noopener">About Orrery</a> · <a href="https://arok.ai/orrery/privacy.html" target="_blank" rel="noopener">Privacy</a> · <a href="https://arok.ai/orrery/terms.html" target="_blank" rel="noopener">Terms</a></p>
	</div>
	<?php
}
