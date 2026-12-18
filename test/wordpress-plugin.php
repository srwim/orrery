<?php
// Run by test/wordpress.test.mjs: php test/wordpress-plugin.php
// WordPress stand-ins: enough to run the Orrery plugin's REST handlers, shortcode, footer button and admin screens.
define('ABSPATH', '/'); define('MINUTE_IN_SECONDS', 60);
$opts = ['orrery_mail_secret' => 's3cret']; $transients = []; $mails = []; $hooks = []; $shortcodes = []; $enq = []; $can = true; $mail_ok = true; $remote = null; $posts_has = false;
function add_action($h, $f, $p = 10) { global $hooks; $hooks[$h][] = $f; } function remove_action() {} function add_filter($h, $f) { global $hooks; $hooks[$h][] = $f; }
function do_action($h, ...$a) { global $hooks; foreach ($hooks[$h] ?? [] as $f) $f(...$a); }
function apply_filters($h, $v) { return $v; }
function register_activation_hook() {} function register_uninstall_hook() {} function plugin_basename($f) { return 'orrery/orrery.php'; }
function add_shortcode($t, $f) { global $shortcodes; $shortcodes[$t] = $f; }
function shortcode_atts($d, $a) { $a = (array) $a; foreach ($d as $k => $v) if (!array_key_exists($k, $a)) $a[$k] = $v; return $a; }
function get_option($k, $d = false) { global $opts; return $opts[$k] ?? $d; }
function update_option($k, $v) { global $opts; $opts[$k] = $v; return true; } function add_option($k, $v) { global $opts; $opts[$k] = $v; } function delete_option($k) { global $opts; unset($opts[$k]); }
function get_transient($k) { global $transients; return $transients[$k] ?? false; } function delete_transient($k) { global $transients; unset($transients[$k]); } function set_transient($k, $v, $t) { global $transients; $transients[$k] = $v; }
function is_email($e) { return filter_var($e, FILTER_VALIDATE_EMAIL) ? $e : false; }
function sanitize_text_field($s) { return trim(strip_tags((string) $s)); } function sanitize_key($s) { return preg_replace('/[^a-z0-9_\-]/', '', strtolower($s)); }
function sanitize_file_name($s) { return preg_replace('/[^A-Za-z0-9._-]/', '', $s); }
function wp_strip_all_tags($s) { return strip_tags($s); }
define('FS_CHMOD_FILE', 0644); function get_filesystem_method() { return 'direct'; } function WP_Filesystem() { global $wp_filesystem; $wp_filesystem = new class { function put_contents($p, $d, $m) { return file_put_contents($p, $d) !== false; } function delete($p, $r) { array_map('unlink', glob($p . '/*')); return rmdir($p); } }; return true; }
function get_temp_dir() { return sys_get_temp_dir(); } function trailingslashit($s) { return rtrim($s, '/') . '/'; } function untrailingslashit($s) { return rtrim($s, '/'); }
function wp_generate_password($n) { return substr(bin2hex(random_bytes($n)), 0, $n); } function wp_mkdir_p($d) { return is_dir($d) || mkdir($d, 0700, true); }
function wp_mail($to, $s, $t, $h = [], $f = []) { global $mails, $mail_ok; $mails[] = [$to, $s, array_map(function ($p) { return [basename($p), file_get_contents($p)]; }, $f), $f, $h]; if (!$mail_ok) do_action('wp_mail_failed', new WP_Error('wp_mail_failed', 'SMTP connect() failed.', [])); return $mail_ok; }
function wp_parse_url($u, $c = -1) { return $c === -1 ? parse_url($u) : parse_url($u, $c); }
function home_url() { return 'https://bramble.example'; }
function esc_url($u) { return htmlspecialchars($u, ENT_QUOTES); } function esc_url_raw($u) { return filter_var($u, FILTER_VALIDATE_URL) ? $u : ''; }
function esc_attr($s) { return htmlspecialchars((string) $s, ENT_QUOTES); } function esc_html($s) { return htmlspecialchars((string) $s, ENT_QUOTES); }
function current_user_can() { global $can; return $can; } function is_admin() { return false; }
function wp_enqueue_script($h, $src) { global $enq; $enq[$h] = $src; }
function wp_remote_get($u) { global $remote, $member_reply; $remote = $u;
  if (strpos($u, '/member?') !== false) return $member_reply;
  return ['code' => 200, 'body' => json_encode(['name' => 'Bramble Test', 'ready' => false, 'categories' => [['name' => 'Yoga'], ['name' => 'Massage']]])]; }
function is_wp_error($x) { return $x instanceof WP_Error; } function wp_remote_retrieve_response_code($r) { return $r['code']; } function wp_remote_retrieve_body($r) { return $r['body']; }
function admin_url($p = '') { return 'https://bramble.example/wp-admin/' . $p; }
function human_time_diff($a, $b) { return max(1, $b - $a) . ' secs'; }
function check_admin_referer() { return true; }
function wp_nonce_field($a = -1, $n = '_wpnonce', $r = true, $echo = true) { $h = '<input type="hidden" name="' . $n . '" value="x">'; if ($echo) echo $h; return $h; }
// Members-only content: cookies, nonces, redirects and the current post.
define('COOKIEPATH', '/'); define('HOUR_IN_SECONDS', 3600); define('DAY_IN_SECONDS', 86400);
function wp_salt() { return 'site-salt'; } function wp_json_encode($v) { return json_encode($v); } function is_ssl() { return true; }
function sanitize_email($e) { return filter_var(trim($e), FILTER_SANITIZE_EMAIL); }
function wp_verify_nonce($n, $a) { return $n === 'x' ? 1 : false; }
function wp_get_referer() { return 'https://bramble.example/education/?orrery_member=no'; }
function add_query_arg($k, $v, $u) { return $u . (strpos($u, '?') === false ? '?' : '&') . $k . '=' . $v; }
function remove_query_arg($k, $u) { return preg_replace('/[?&]' . preg_quote($k, '/') . '=[^&]*/', '', $u); }
function is_singular() { return true; } function get_post() { global $the_post; return $the_post; }
function has_shortcode($c, $t) { return strpos($c, '[' . $t) !== false; } function nocache_headers() { global $nocache; $nocache = true; }
function do_shortcode($c) { return $c; } function wp_safe_redirect($u) { global $redirected; $redirected = $u; }
function wp_unslash($v) { return $v; } function selected($a, $b) { echo $a === $b ? 'selected' : ''; }
function submit_button($t) { echo '<button>' . $t . '</button>'; }
function wp_get_current_user() { return (object) ['user_email' => 'owner@bramble.example']; }
function get_current_screen() { return (object) ['id' => 'dashboard']; }
class WP_Error { public $code; public $msg; public $data; function __construct($c, $m, $d) { $this->code = $c; $this->msg = $m; $this->data = $d; } function get_error_message() { return $this->msg; } }
class WP_REST_Request { public $h; public $b; function __construct($h, $b) { $this->h = $h; $this->b = $b; }
  function get_header($k) { return $this->h[str_replace('_', '-', $k)] ?? null; } function get_body() { return $this->b; } }
// Options table stand-in: option_name is unique, as in WordPress, so INSERT IGNORE inserts once and then affects nothing.
class WPDB { public $posts = 'wp_posts'; public $options = 'wp_options'; public $rows = []; public $log = [];
  function esc_like($t) { return addcslashes($t, '_%\\'); }
  function prepare($q, ...$a) { $i = 0; return preg_replace_callback('/%[sd]/', function ($m) use (&$i, $a) { $v = $a[$i++]; return $m[0] === '%d' ? (string) (int) $v : "'" . addslashes($v) . "'"; }, $q); }
  function query($q) { $this->log[] = $q;
    if (preg_match("/^INSERT IGNORE INTO wp_options \\(option_name, option_value, autoload\\) VALUES \\('([^']+)', '(\\d+)', 'no'\\)$/", $q, $m)) { if (isset($this->rows[$m[1]])) return 0; $this->rows[$m[1]] = (int) $m[2]; return 1; }
    if (preg_match("/^DELETE FROM wp_options WHERE option_name LIKE 'orrery\\\\\\\\_seen\\\\\\\\_%'(?: AND option_value < (\\d+))?$/", $q, $m)) { $n = 0; foreach ($this->rows as $k => $v) if (strpos($k, 'orrery_seen_') === 0 && (!isset($m[1]) || $v < (int) $m[1])) { unset($this->rows[$k]); $n++; } return $n; }
    throw new Exception('unexpected query: ' . $q); } }
class WP_Query { public $q; function __construct($q) { global $queries; $queries[] = $q; $this->q = $q; } function have_posts() { global $posts_has; return $posts_has && $this->q['s'] === '[orrery'; } }
$wpdb = new WPDB();
ob_start(); // cookies are headers: nothing may be sent before them
require __DIR__ . '/../wordpress/orrery/orrery.php';

$fail = 0; function check($name, $ok) { global $fail; echo ($ok ? 'ok   ' : 'FAIL ') . $name . "\n"; if (!$ok) $fail++; }
function signed($body) { $ts = (string) time(); return new WP_REST_Request(['x-orrery-timestamp' => $ts, 'x-orrery-signature' => hash_hmac('sha256', $ts . '.' . $body, 's3cret')], $body); }

// Before connecting: the shortcode tells admins where to go, and shows nothing to visitors.
check('unconnected shortcode points admins to the Orrery page', strpos($shortcodes['orrery']([]), 'Orrery page in your WordPress menu') !== false);
$can = false; check('unconnected shortcode is empty for visitors', $shortcodes['orrery']([]) === ''); $can = true;

// Connecting from the app: hello fills in the booking page and records when, with a signed request only.
$body = json_encode(['name' => 'Bramble Test', 'booking' => 'https://orrery.arok.ai/b/bramble', 'app' => 'https://orrery.arok.ai/app']);
$req = signed($body);
check('hello verifies', orrery_mail_verify($req) === true);
check('the same request again is refused', orrery_mail_verify($req)->data['status'] === 409);
check('so is the same request with its signature in capitals', orrery_mail_verify(new WP_REST_Request(['x-orrery-timestamp' => $req->h['x-orrery-timestamp'], 'x-orrery-signature' => strtoupper($req->h['x-orrery-signature'])], $body))->data['status'] === 409);
check('a fresh request signed in capitals still verifies once', (function () { $r = signed('{}'); $r->h['x-orrery-signature'] = strtoupper($r->h['x-orrery-signature']); return orrery_mail_verify($r) === true && orrery_mail_verify(signed('{}'))->data['status'] === 409; })());
check('a cut or padded signature is refused', (function () { $r = signed('{"x":1}'); $full = $r->h['x-orrery-signature']; $r->h['x-orrery-signature'] = substr($full, 0, 40); $a = orrery_mail_verify($r)->data['status']; $r->h['x-orrery-signature'] = $full . '00'; return $a === 401 && orrery_mail_verify($r)->data['status'] === 401; })());
check('the used signature is claimed with one atomic insert, not a read then a write', (function () { global $wpdb; $n = count($wpdb->log); orrery_mail_verify(signed('{"y":2}')); return preg_match('/^INSERT IGNORE INTO wp_options/', end($wpdb->log)) === 1 && count(preg_grep('/^SELECT/', array_slice($wpdb->log, $n))) === 0; })());
check('two copies racing: the database lets exactly one through', (function () { global $wpdb; $r = signed('{"z":3}'); $wpdb->rows['orrery_seen_' . $r->h['x-orrery-signature']] = time(); return orrery_mail_verify($r)->data['status'] === 409; })());
check('used signatures older than twice the window are cleared', (function () { global $wpdb; $wpdb->rows['orrery_seen_' . str_repeat('a', 64)] = time() - ORRERY_MAIL_WINDOW * 3; orrery_mail_verify(signed('{"w":4}')); return !isset($wpdb->rows['orrery_seen_' . str_repeat('a', 64)]); })());
$h = orrery_mail_hello($req);
check('hello answers with the sending address', $h['from'] === 'wordpress@bramble.example' && $h['plugin'] === ORRERY_VERSION);
check('hello saves the booking page address', get_option('orrery_booking_url') === 'https://orrery.arok.ai/b/bramble');
check('hello records the connection', orrery_status()['business'] === 'Bramble Test' && orrery_status()['connected_at'] > 0);
check('a bad booking address from hello is ignored', (function () { orrery_mail_hello(signed(json_encode(['booking' => 'javascript:alert(1)']))); return get_option('orrery_booking_url') === 'https://orrery.arok.ai/b/bramble'; })());
check('a signed hello can\'t move the booking page to another host', (function () { orrery_mail_hello(signed(json_encode(['booking' => 'https://evil.example/b/bramble']))); return get_option('orrery_booking_url') === 'https://orrery.arok.ai/b/bramble'; })());
check('nor to a look-alike host', (function () { foreach (['https://orrery.arok.ai.evil.example/b/x', 'https://evil.example/https://orrery.arok.ai/b/x', 'http://orrery.arok.ai/b/x'] as $u) orrery_mail_hello(signed(json_encode(['booking' => $u]))); return get_option('orrery_booking_url') === 'https://orrery.arok.ai/b/bramble'; })());
check('the app link is on the Orrery host', orrery_app('/setup') === 'https://orrery.arok.ai/app/setup');

// Shortcodes: the form, a button, a starting tab; the script comes from the booking page's host.
$form = $shortcodes['orrery'](['tab' => 'Yoga']);
check('form shortcode', $form === '<a href="https://orrery.arok.ai/b/bramble" data-orrery data-tab="Yoga">Book online</a>');
check('embed script enqueued from the booking host', $enq['orrery-embed'] === 'https://orrery.arok.ai/embed.js');
check('button shortcode with label', $shortcodes['orrery'](['button', 'label' => 'Book a class']) === '<a href="https://orrery.arok.ai/b/bramble" data-orrery="button">Book a class</a>');
check('tab is escaped', strpos($shortcodes['orrery'](['tab' => '"><script>']), '<script>') === false);

// Floating button: off, every page, or every page without the form.
$foot = function () { global $hooks; ob_start(); foreach ($hooks['wp_footer'] as $f) $f(); return ob_get_clean(); };
update_option('orrery_float_button', '0'); check('float off', $foot() === '');
update_option('orrery_float_button', '1'); check('float on every page', strpos($foot(), 'data-orrery="button"') !== false);
check('its fallback link is marked for the script to replace, and sits in the corner until then', preg_match('/<a data-float style="position:fixed;right:16px;bottom:16px;z-index:9999" href="[^"]+" data-orrery="button">Book<\/a>/', $foot()) === 1);
update_option('orrery_float_button', 'skip'); $GLOBALS['orrery_has_form'] = true; check('float skipped where the form is', $foot() === '');
$GLOBALS['orrery_has_form'] = false; check('float shown where the form is not', strpos($foot(), 'data-orrery="button"') !== false);

// Sending: success and failure are recorded with times and the mail error, never the recipient.
$send = json_encode(['to' => ['client@example.com'], 'subject' => 'Booked', 'text' => 'See you']);
check('send works', orrery_mail_send(signed($send)) === ['sent' => true] && orrery_status()['last_sent'] > 0);
$ics = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
$with = json_encode(['to' => ['client@example.com'], 'subject' => 'Booked', 'text' => 'See you', 'attachments' => [['filename' => 'invite.ics', 'content' => base64_encode($ics)], ['filename' => 'evil.php', 'content' => base64_encode('<?php')]]]);
check('an invite is attached as a file, through the filesystem API', orrery_mail_send(signed($with)) === ['sent' => true] && end($mails)[2] === [['invite.ics', $ics]]);
check('and removed once the message is handed off', !file_exists(dirname(end($mails)[3][0])));
// Marketing email: Orrery's unsubscribe link becomes a one-click List-Unsubscribe header; a link anywhere else is ignored.
$news = function ($unsub) { orrery_mail_send(signed(json_encode(['to' => ['client@example.com'], 'subject' => 'News', 'text' => 'Hi', 'list_unsubscribe' => $unsub]))); global $mails; return implode("\n", end($mails)[4]); };
check('marketing email gets one-click unsubscribe headers', strpos($news('https://orrery.arok.ai/u/abc.def'), "List-Unsubscribe: <https://orrery.arok.ai/u/abc.def>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click") !== false);
check('an unsubscribe link on another host is left out', strpos($news('https://evil.example/u/abc'), 'List-Unsubscribe') === false && strpos($news('https://orrery.arok.ai/u/a> b'), 'List-Unsubscribe') === false);
check('booking emails have none', (function () use ($send) { global $mails; orrery_mail_send(signed($send)); return strpos(implode("\n", end($mails)[4]), 'List-Unsubscribe') === false; })());
$mail_ok = false; $r = orrery_mail_send(signed($send)); $mail_ok = true;
check('a failed send is reported', $r instanceof WP_Error && orrery_status()['last_error'] === 'SMTP connect() failed.');
check('status holds no client details', strpos(json_encode(orrery_status()), 'client@example.com') === false);

// Admin screens render, lead to the app, and offer the business's tabs.
ob_start(); orrery_admin_page(); $page = ob_get_clean();
check('admin page opens the app', strpos($page, 'href="https://orrery.arok.ai/app" target="_blank"') !== false);
check('admin page has the sign-up route', strpos($page, 'https://orrery.arok.ai/app/login') !== false);
check('connect link carries this site', strpos($page, 'https://orrery.arok.ai/app/setup?site=https%3A%2F%2Fbramble.example') !== false);
check('tabs from the booking page are offered', strpos($page, '<option>Yoga</option>') !== false && $remote === 'https://orrery.arok.ai/v1/bramble/config');
check('not-live state names what to do', strpos($page, 'Bramble Test isn&#039;t taking bookings yet') !== false);
check('the failed email shows on the page', strpos($page, 'SMTP connect() failed.') !== false);
ob_start(); orrery_dashboard_box(); $box = ob_get_clean();
check('dashboard box opens the app', strpos($box, 'Open the Orrery app') !== false && strpos($box, 'could not be sent') !== false);
$_POST = ['orrery_action' => 'rotate']; ob_start(); orrery_admin_page(); ob_end_clean();
check('replacing the secret marks the site disconnected', empty(orrery_status()['connected_at']) && get_option('orrery_mail_secret') !== 's3cret');
// Even an administrator's own entry, or a value written straight into the database, can't take the script elsewhere.
$_POST = ['orrery_action' => 'page', 'booking_url' => 'https://evil.example/b/bramble', 'float' => '0']; ob_start(); orrery_admin_page(); $page = ob_get_clean();
check('the settings page refuses a booking page on another host, and says how to self-host', get_option('orrery_booking_url') === 'https://orrery.arok.ai/b/bramble' && strpos($page, 'define(&#039;ORRERY_ORIGIN&#039;') !== false);
update_option('orrery_booking_url', 'https://evil.example/b/bramble');
check('a stored page on another host is not used', orrery_booking_url() === '' && orrery_origin() === 'https://orrery.arok.ai');
update_option('orrery_booking_url', 'https://orrery.arok.ai/b/bramble');
$_POST = [];
update_option('orrery_float_button', '0'); $posts_has = false; $transients = [];
check('no shortcode yet: placing booking is still to do', orrery_steps()[2]['done'] === false);
$posts_has = true; check('the answer is cached', orrery_steps()[2]['done'] === false);
foreach ($hooks['save_post'] as $f) $f();
check('saving a post clears it, and the shortcode is found', orrery_steps()[2]['done'] === true && end($queries)['post_status'] === 'publish');
// Members-only content: only members on the listed plans see it; the rest get a sign-in box and never the content.
$secret = 'Lab results archive';
$gate = function ($plans = 'Laboratory, Corporate') use ($shortcodes, $secret) { return $shortcodes['orrery_access'](['plans' => $plans], $secret); };
$the_post = (object) ['post_content' => 'Intro [orrery_access plans="Laboratory"]x[/orrery_access]']; $nocache = false;
orrery_member_page();
check('a page with the block is kept out of caches', $nocache === true && defined('DONOTCACHEPAGE'));
check('signed out: the sign-in box, never the content', strpos($gate(), 'Members only') !== false && strpos($gate(), $secret) === false && strpos($gate(), 'name="orrery_code"') !== false);
check('the sign-in box uses the theme\'s button style and full-width fields', strpos($gate(), 'class="wp-element-button"') !== false && strpos($gate(), 'width:100%') !== false);
check('it says who it is for and links to joining', strpos($gate(), 'for Laboratory, Corporate members') !== false && strpos($gate(), 'href="https://orrery.arok.ai/b/bramble">Become a member') !== false);
$signin = function ($code, $email) { $_POST = ['orrery_member_action' => 'in', '_orrery_member' => 'x', 'orrery_code' => $code, 'orrery_email' => $email]; $to = orrery_member_post(); $_POST = []; return $to; };
$member_reply = ['code' => 404, 'body' => '{"error":"no"}'];
check('a wrong code or email goes back with a message', $signin('NOPE', 'kim@example.com') === 'https://bramble.example/education/?orrery_member=no' && orrery_member() === null);
$member_reply = new WP_Error('http', 'down', []);
check('Orrery unreachable: try again later', $signin('LABDEMO26', 'kim@example.com') === 'https://bramble.example/education/?orrery_member=later');
$member_reply = ['code' => 200, 'body' => json_encode(['plan' => 'Laboratory', 'planId' => 'pl_lab'])];
check('signing in asks Orrery with the code and email', $signin('lab-demo 26', 'Kim@Example.com') === 'https://bramble.example/education/' && strpos($remote, '/v1/bramble/member?code=LABDEMO26&email=kim%40example.com') !== false);
check('a Laboratory member sees it', $gate() === $secret && $gate('') === $secret && $gate('laboratory') === $secret);
check('but not a Corporate-only block', strpos($gate('Corporate'), "signed in with a Laboratory membership, which doesn't include it") !== false && strpos($gate('Corporate'), $secret) === false);
check('the cookie is signed: changing the plan in it locks them out', (function () use ($gate) { $c = explode('.', $_COOKIE['orrery_member']); $m = json_decode(hex2bin($c[0]), true); $m['plan'] = 'Corporate'; $_COOKIE['orrery_member'] = bin2hex(json_encode($m)) . '.' . $c[1]; $locked = orrery_member() === null; return $locked; })());
$signin('LABDEMO26', 'kim@example.com');
check('a stale form is refused', (function () { $_POST = ['orrery_member_action' => 'in', '_orrery_member' => 'old', 'orrery_code' => 'X', 'orrery_email' => 'x@example.com']; $to = orrery_member_post(); $_POST = []; return strpos($to, 'orrery_member=expired') !== false; })());
// After 12 hours the membership is checked again: still current keeps access, ended removes it, unreachable keeps the last answer.
$age = function () { $c = explode('.', $_COOKIE['orrery_member']); $m = json_decode(hex2bin($c[0]), true); $m['at'] = time() - 13 * 3600; orrery_member_remember($m); };
$age(); $member_reply = new WP_Error('http', 'down', []); orrery_member_page();
check('unreachable: still signed in', orrery_member()['plan'] === 'Laboratory');
$age(); $member_reply = ['code' => 200, 'body' => json_encode(['plan' => 'Corporate'])]; orrery_member_page();
check('renewed on a new plan: the plan follows', orrery_member()['plan'] === 'Corporate' && time() - orrery_member()['at'] < 5);
$age(); $member_reply = ['code' => 404, 'body' => '{}']; orrery_member_page();
check('ended: signed out', orrery_member() === null && strpos($gate(), 'Members only') !== false);
$member_reply = ['code' => 200, 'body' => json_encode(['plan' => 'Laboratory'])]; $signin('LABDEMO26', 'kim@example.com');
$_POST = ['orrery_member_action' => 'out', '_orrery_member' => 'x']; orrery_member_post(); $_POST = [];
check('signing out', orrery_member() === null);
ob_start(); orrery_admin_page(); $page = ob_get_clean();
check('the admin page shows the members-only code with the plans', strpos($page, '[orrery_access plans=') !== false && strpos($page, 'data-copy="orrery-access"') !== false);
// A self-hosted Orrery: the site's administrator sets the host in wp-config.php, and only that host is used.
define('ORRERY_ORIGIN', 'https://book.example.org/');
check('ORRERY_ORIGIN sets the one host', orrery_origin() === 'https://book.example.org' && orrery_booking_url() === '');
orrery_mail_hello(signed(json_encode(['booking' => 'https://book.example.org/b/bramble'])));
check('and hello may then point at a page there', orrery_booking_url() === 'https://book.example.org/b/bramble' && orrery_app() === 'https://book.example.org/app');
orrery_mail_hello(signed(json_encode(['booking' => 'https://orrery.arok.ai/b/bramble'])));
check('but nowhere else', orrery_booking_url() === 'https://book.example.org/b/bramble');
$src = file_get_contents(__DIR__ . '/../wordpress/orrery/orrery.php');
check('app links point where things live since Orrery 0.15: services, brand and Book button in the page editor', !preg_match('/setup#(services|brand|book-button)/', $src) && substr_count($src, "/page#tab=") >= 4);
check('Clients is linked from the Orrery page and the toolbar', strpos($src, "['Clients', '/clients']") !== false && strpos($src, "orrery_app('/clients')") !== false);
// Last, since it clears everything: uninstalling removes the settings and the used-signature rows.
orrery_uninstall();
check('uninstalling removes the settings and the used-signature rows', get_option('orrery_mail_secret') === false && !preg_grep('/^orrery_seen_/', array_keys($wpdb->rows)));
exit($fail ? 1 : 0);
