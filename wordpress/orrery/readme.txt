=== Orrery: Booking, Payments and CRM ===
Contributors: srwim
Tags: booking, appointments, calendar, crm, membership
Requires at least: 6.3
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.4.1
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Bookings, orders and memberships on your site, deposits through your own Stripe, and every client in one place. Google Calendar syncs both ways.

== Description ==

Bookings, orders, payments and clients, in one orbit.

Let visitors book a time, order work with no time to pick, or join a membership, right on your WordPress site. Payments go straight to your own Stripe account: deposits, balances, damage holds and subscriptions, each shown plainly before anyone pays. Staff calendars sync with Google Calendar both ways. Every client's bookings, orders, quotes and emails sit in one place in the Orrery app, so you know who to follow up with.

Orrery works for appointments, classes, rooms and courts, rentals, nightly stays, deliveries, lab tests and custom work.

This plugin connects your WordPress site to your Orrery account:

* **The booking form on any page.** Add the `[orrery]` shortcode where booking should go. Start on a particular tab with `[orrery tab="Yoga"]`.
* **Book buttons.** `[orrery button]` opens booking in a side panel, or turn on a floating Book button for every page.
* **Booking emails from your own address.** Confirmations, reminders and changes go out through this site's mail (and your SMTP plugin, if you use one), so clients hear from you, not from a service.
* **Members-only content.** Wrap anything in `[orrery_access plans="Laboratory, Corporate"]...[/orrery_access]` and only members on those plans see it. Others get a sign-in box (their member code and email) and a link to become a member; the content is never sent to them.
* **Your clients in one place.** The Orrery app keeps every client's history, turns quote requests into a pipeline you work through, and emails clients from your own address. With marketing email on, clients who tick the box get your news and offers, each with an unsubscribe link, or go straight to your Mailchimp audience or HubSpot account.
* **A way into the app.** An Orrery menu, a Dashboard box and toolbar links lead straight to your bookings, clients, services, hours and team in the Orrery app.

The booking form takes its font and colours from your theme and checks them for contrast, so it reads well on light and dark sites without extra CSS.

Services, prices, hours, staff, payments and how the booking page looks are all managed in the Orrery app at orrery.arok.ai. You need an Orrery account (free to create; Orrery takes 1% of card payments, plus Stripe's own fee) and a Stripe account for payments.

== External services ==

This plugin connects to Orrery, a booking service run by Consolidated Technologies LLC (Orrery by Arok.AI), at orrery.arok.ai. It's needed to show your booking form and to send your booking emails. Nothing is sent to Orrery until you connect the plugin to your account.

* **Booking page settings.** Once connected, the plugin asks orrery.arok.ai for your booking page's public settings (its name, whether it's taking bookings, and its tab names) to show on the Orrery page in your dashboard. The request carries only your booking page address. Cached for five minutes.
* **The booking form and Book button.** Pages with the shortcode or floating button load Orrery's booking script from orrery.arok.ai in the visitor's browser. It loads available times and prices. When a visitor books, orders, joins a waitlist or asks for a quote, what they enter (name, email, and a phone number or answers if your service asks for them, and whether they ticked the box for your news and offers, if you turned that on) goes to Orrery to make the booking or record the request, and card payments are taken by Stripe on your own Stripe account.
* **Emails from your address.** Orrery sends signed requests to this site's REST route (`/wp-json/orrery/v1/mail`) with each email to deliver: booking emails (confirmations, reminders, changes), messages your staff write to a client in the app, and, only if you turn on marketing email in Orrery, your news and offers to clients who asked for them. Each request holds the recipient, subject, message, a reply-to address, a calendar invite for bookings, and for marketing email the unsubscribe link on orrery.arok.ai. The plugin sends it with `wp_mail()` and answers with whether it was sent. It keeps only when it last sent and the last error, never client details.
* **Members-only content.** When a visitor signs in on a members-only block, the plugin sends the member code and email they typed to orrery.arok.ai to confirm the membership, and again every 12 hours while they stay signed in. This site then remembers the membership in a cookie (`orrery_member`, signed with this site's keys, 30 days) holding the code, email and plan name. Nothing is sent for visitors who don't sign in.
* **Connecting.** When you connect in the Orrery app, Orrery calls this site's `/wp-json/orrery/v1/hello` route with your business name and booking page address; the plugin answers with this site's sending address and the plugin version.

Orrery's [Terms of Service](https://arok.ai/orrery/terms.html) and [Privacy Policy](https://arok.ai/orrery/privacy.html). Card payments are processed by Stripe: [Stripe Services Agreement](https://stripe.com/legal/ssa) and [Stripe Privacy Policy](https://stripe.com/privacy).

== Installation ==

1. Install and activate the plugin, then open **Orrery** in your WordPress menu.
2. Click **Open the Orrery app** and sign in, or create your account with your business name. The setup guide walks you through services, hours and payments.
3. Back on the Orrery page in WordPress, copy the secret and click **Connect to Orrery**. Paste the secret in the app and press Connect. Orrery sends you a test email and fills in your booking page address here.
4. Add a Shortcode block with `[orrery]` to a page, or turn on the floating Book button.

== Frequently Asked Questions ==

= Can I run my own Orrery? =

Yes. Add `define( 'ORRERY_ORIGIN', 'https://your-orrery-host' );` to wp-config.php. The plugin then loads Orrery's script from, and talks to, that host only. Without it, the host is https://orrery.arok.ai. Nothing sent to the site can change it.

= Do I need an Orrery account? =

Yes. The plugin puts your Orrery booking page on your site and sends its emails; the bookings themselves are run in the Orrery app. Creating an account is free.

= What does it cost? =

Orrery takes 1% of each card payment, and Stripe charges its own processing fee. There's no subscription.

= Where do payments go? =

Straight to your own Stripe account. Orrery never holds your money.

= Does it work with my SMTP plugin? =

Yes. Booking emails go through `wp_mail()`, so they use whatever your site already sends mail with. For reliable delivery, use an SMTP plugin connected to your mailbox.

= Will it match my theme? =

The booking form uses your theme's body font and reads your page's colours, then checks every colour for contrast. On a dark theme it uses your theme's light text and link colour; over a photo or gradient it brings its own background. You set the accent colour and logo in the app under the page editor, Look.

= Can clients see Orrery's name? =

A small "Bookings by Orrery" credit appears inside the booking form. Your business name, logo and colours lead everywhere else.

== Screenshots ==

1. Bookings, orders, payments and clients: a real booking page, paid up front and synced with Google Calendar.
2. Clients: quote requests as a pipeline, every client's history, and email from your own address.
3. Orders with no time to pick: every order from placed to done, with a status email at each step.
4. Members only, by plan: one shortcode shows content to members and a sign-in box to everyone else.
5. Two-way Google Calendar sync: busy time blocks bookings, or only the open time you add can be booked.
6. Every rule, said plainly: deposits, balances, refund windows and damage holds shown before anyone pays.
7. The page editor: colours, words, menu and services beside a live preview, published when you're ready.
8. Any trade, one plugin: pick your trade and Orrery sets the money rules and example services.
9. Set up from WordPress: a shortcode for the booking form, a floating Book button, and booking emails from your own site.

== Changelog ==

= 1.4.1 =
* The members-only sign-in box uses your theme's button style and full-width fields.
* A new directory listing: description and screenshots for clients, orders and members-only content.

= 1.4.0 =
* Members-only content: `[orrery_access]` shows what it wraps only to members, by plan, with a sign-in box for everyone else. Pages with it are kept out of page caches.
* Clients: a Clients link in the Orrery menu and toolbar, for the app's client list, quote pipeline and email.
* Marketing email sent through this site carries a one-click unsubscribe header (List-Unsubscribe), so mail apps can offer their own unsubscribe button.
* The external services section now lists every kind of email Orrery sends through this site.

= 1.3.4 =
* Screenshots for the plugin directory.
* The floating Book button no longer leaves its plain "Book" link at the bottom of the page.
* Links to services, your brand and the Book button open the app's page editor, where they now live.
* Tested with WordPress 7.2.

= 1.3.3 =
* Security: a signed request from Orrery is marked used with one atomic database insert, so two copies arriving at the same moment can't both send an email. Marks older than ten minutes are cleared as new requests arrive, and uninstalling removes them all.

= 1.3.2 =
* Security: replay protection for signed requests from Orrery now keys on the whole signature in one letter case, so the same request sent again with the signature in capitals is refused like any other repeat.

= 1.3.1 =
* Security: the booking page, and so the script this site loads, can only be on Orrery's own host (https://orrery.arok.ai). Connecting from the app can no longer point it anywhere else. A self-hosted Orrery is set by the site's administrator in wp-config.php with define( 'ORRERY_ORIGIN', 'https://your-orrery-host' ).

= 1.3.0 =
* Ready for the WordPress.org directory: readme with the external services Orrery uses, admin styles and script loaded through WordPress.
* The booking form reads your theme more carefully: body font and text colour from your content rather than the block that holds it, your link colour when the accent wouldn't show, and its own background over photos and gradients.

= 1.2.0 =
* An Orrery menu, Dashboard box and toolbar links into the app, a setup checklist, a shortcode builder and the floating Book button setting.

= 1.1.0 =
* One plugin for the booking form, Book buttons and booking emails.

== Upgrade Notice ==

= 1.4.1 =
The members-only sign-in box matches your theme.

= 1.4.0 =
Show content only to your members with [orrery_access]; marketing email gets one-click unsubscribe.

= 1.3.4 =
Links into the app open the right place again; tested with WordPress 7.2.

= 1.3.3 =
Security: simultaneous copies of a signed request from Orrery can't send duplicate emails.

= 1.3.2 =
Security: a signed request from Orrery can't be repeated by changing its signature's letter case.

= 1.3.1 =
Security: the booking script always comes from Orrery's own host; connecting can't point it anywhere else.

= 1.3.0 =
The booking form adapts to dark and photo-backed themes without extra CSS.
