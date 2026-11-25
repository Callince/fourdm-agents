"""WordPress adapter: a block theme whose sections are dynamic blocks editors can change in the block editor."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from .. import color, library
from ..sir import Site
from ..template import PIC, pic_sizes
from . import compile as comp, nextjs, static

FUNCTIONS = r"""<?php
/**
 * Theme setup.
 *
 * @package Site
 */

defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/inc/template-tags.php';
require_once __DIR__ . '/inc/blocks.php';
require_once __DIR__ . '/inc/import.php';

add_action(
	'after_setup_theme',
	static function () {
		add_theme_support( 'title-tag' );
		add_theme_support( 'post-thumbnails' );
		add_theme_support( 'editor-styles' );
		add_editor_style( 'assets/site.css' );
	}
);

add_action(
	'wp_enqueue_scripts',
	static function () {
		$version = wp_get_theme()->get( 'Version' );
		wp_enqueue_style( 'site', get_theme_file_uri( 'assets/site.css' ), array(), $version );
		wp_enqueue_script(
			'site',
			get_theme_file_uri( 'assets/site.js' ),
			array(),
			$version,
			array(
				'strategy'  => 'defer',
				'in_footer' => false,
			)
		);
	}
);

// Design attributes drive the stylesheet's look switches. The language is the one the site was written in.
add_filter(
	'language_attributes',
	static fn( $output ) => preg_replace( '/lang="[^"]*"/', 'lang="' . esc_attr( SITE_LANG ) . '"', $output ) . ' ' . SITE_LOOK
);

// The theme brings its own skip link.
remove_action( 'wp_enqueue_scripts', 'wp_enqueue_block_template_skip_link' );
remove_action( 'wp_footer', 'the_block_template_skip_link' );

// Bundled markup names theme files with a token, so the theme folder can be called anything. The current page is marked in the menu.
add_filter(
	'render_block_core/html',
	static function ( $html ) {
		$html = str_replace( '%THEME%', esc_url( get_theme_file_uri() ), $html );
		if ( str_contains( $html, 'site-head' ) && isset( $_SERVER['REQUEST_URI'] ) ) {
			$path = trailingslashit( (string) wp_parse_url( sanitize_url( wp_unslash( $_SERVER['REQUEST_URI'] ) ), PHP_URL_PATH ) );
			$html = str_replace( '<a href="' . esc_attr( $path ) . '">', '<a href="' . esc_attr( $path ) . '" aria-current="page">', $html );
		}
		return $html;
	}
);

/**
 * What the site was published with for the page being shown: title, description and structured data.
 */
function site_page(): array {
	if ( ! is_page() ) {
		return array();
	}
	$path = is_front_page() ? '/' : trailingslashit( '/' . get_page_uri() );
	foreach ( site_data( 'pages' ) as $page ) {
		if ( $page['path'] === $path ) {
			return $page;
		}
	}
	return array();
}

add_filter(
	'pre_get_document_title',
	static fn( $title ) => site_page()['title'] ?? $title
);

add_action(
	'wp_head',
	static function () {
		$page = site_page();
		if ( ! $page || defined( 'WPSEO_VERSION' ) || defined( 'RANK_MATH_VERSION' ) ) {
			return; // an SEO plugin takes over when there is one.
		}
		$tags = array(
			'og:type'        => 'website',
			'og:site_name'   => get_bloginfo( 'name' ),
			'og:title'       => $page['title'],
			'og:description' => $page['description'],
			'og:url'         => get_permalink(),
			'og:image'       => get_theme_file_uri( 'assets/img/og.png' ),
		);
		foreach ( $tags as $key => $value ) {
			printf( '<meta property="%s" content="%s">' . "\n", esc_attr( $key ), esc_attr( $value ) );
		}
		echo '<meta name="twitter:card" content="summary_large_image">' . "\n";
		if ( ! has_site_icon() ) {
			printf( '<link rel="icon" href="%s" type="image/svg+xml">' . "\n", esc_url( get_theme_file_uri( 'assets/img/icon.svg' ) ) );
		}
		printf( '<script type="application/ld+json">%s</script>' . "\n", wp_json_encode( $page['jsonLd'], JSON_HEX_TAG | JSON_UNESCAPED_UNICODE ) ); // phpcs:ignore WordPress.Security.EscapeOutput -- encoded JSON.
	}
);

// New uploads are stored as WebP so the site stays fast after launch.
add_filter(
	'image_editor_output_format',
	static function ( $formats ) {
		$formats['image/jpeg'] = 'image/webp';
		$formats['image/png']  = 'image/webp';
		return $formats;
	}
);

add_action(
	'wp_head',
	static function () {
		if ( ! is_page() ) {
			return;
		}
		$description = get_post_meta( get_the_ID(), 'site_description', true );
		if ( $description ) {
			printf( '<meta name="description" content="%s">' . "\n", esc_attr( $description ) );
		}
	},
	1
);

add_action(
	'send_headers',
	static function () {
		header( 'X-Content-Type-Options: nosniff' );
		header( 'Referrer-Policy: strict-origin-when-cross-origin' );
		header( 'Permissions-Policy: camera=(), microphone=(), geolocation=()' );
	}
);
"""

TAGS = r"""<?php
/**
 * Small output helpers used by the section blocks.
 *
 * @package Site
 */

defined( 'ABSPATH' ) || exit;

/**
 * Reads a bundled JSON file once.
 *
 * @param string $name File name without extension.
 */
function site_data( string $name ): array {
	static $cache = array();
	if ( ! isset( $cache[ $name ] ) ) {
		$cache[ $name ] = wp_json_file_decode( get_theme_file_path( "content/{$name}.json" ), array( 'associative' => true ) ) ?? array();
	}
	return $cache[ $name ];
}

/**
 * Brand and contact details.
 */
function site_info(): array {
	return site_data( 'site' )['info'] ?? array();
}

/**
 * Merges a block's content with its id and tone.
 *
 * @param array $attributes Block attributes.
 */
function site_section( array $attributes ): array {
	return array_merge(
		(array) ( $attributes['content'] ?? array() ),
		array(
			'id'   => $attributes['sectionId'] ?? wp_unique_id( 'section-' ),
			'tone' => $attributes['tone'] ?? 'base',
		)
	);
}

/**
 * Responsive picture: bundled asset id, or a media library attachment id.
 */
function site_picture( $id, string $css_class, string $sizes, bool $eager ): void {
	if ( is_numeric( $id ) ) {
		printf(
			'<span class="%s">%s</span>',
			esc_attr( $css_class ),
			wp_get_attachment_image(
				(int) $id,
				'full',
				false,
				array(
					'sizes'         => $sizes,
					'loading'       => $eager ? 'eager' : 'lazy',
					'fetchpriority' => $eager ? 'high' : 'auto',
				)
			)
		);
		return;
	}

	$asset = site_data( 'media' )[ $id ] ?? null;
	if ( ! $asset ) {
		printf( '<span class="%s" aria-hidden="true"></span>', esc_attr( $css_class ) );
		return;
	}
	if ( ! empty( $asset['svg'] ) ) {
		printf( '<span class="%s">%s</span>', esc_attr( $css_class ), $asset['svg'] ); // phpcs:ignore WordPress.Security.EscapeOutput -- bundled artwork.
		return;
	}

	$base   = get_theme_file_uri( 'assets/media/' );
	$srcset = static fn( $ext ) => implode( ', ', array_map( static fn( $s ) => esc_url( "{$base}{$s['file']}.{$ext}" ) . " {$s['w']}w", $asset['sizes'] ) );
	$middle = $asset['sizes'][ (int) floor( count( $asset['sizes'] ) / 2 ) ];
	printf(
		'<picture class="%1$s"><source type="image/avif" srcset="%2$s" sizes="%3$s"><img src="%4$s" srcset="%5$s" sizes="%3$s" width="%6$d" height="%7$d" alt="%8$s" loading="%9$s" fetchpriority="%10$s" decoding="async"></picture>',
		esc_attr( $css_class ),
		$srcset( 'avif' ), // phpcs:ignore WordPress.Security.EscapeOutput -- escaped above.
		esc_attr( $sizes ),
		esc_url( "{$base}{$middle['file']}.webp" ),
		$srcset( 'webp' ), // phpcs:ignore WordPress.Security.EscapeOutput -- escaped above.
		(int) $asset['w'],
		(int) $asset['h'],
		esc_attr( $asset['alt'] ),
		$eager ? 'eager' : 'lazy',
		$eager ? 'high' : 'auto'
	);
}

/**
 * Button or text link.
 */
function site_button( $link, string $kind ): void {
	if ( empty( $link['label'] ) ) {
		return;
	}
	$events = array(
		'primary' => 'cta_primary',
		'ghost'   => 'cta_secondary',
		'text'    => 'link',
	);
	$href   = str_starts_with( $link['href'], '/' ) ? home_url( $link['href'] ) : $link['href'];
	printf( '<a class="btn %s" href="%s" data-event="%s">%s', esc_attr( $kind ), esc_url( $href ), esc_attr( $events[ $kind ] ?? 'link' ), esc_html( $link['label'] ) );
	if ( 'ghost' !== $kind ) {
		site_icon( 'arrow-right' );
	}
	echo '</a>';
}

/**
 * Inline icon.
 */
function site_icon( string $name ): void {
	$icons = site_data( 'icons' );
	printf(
		'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">%s</svg>',
		$icons[ $name ] ?? $icons['circle-check'] // phpcs:ignore WordPress.Security.EscapeOutput -- bundled icon set.
	);
}

/**
 * Heading with *emphasis* and | line breaks.
 */
function site_title( string $text, string $tag, string $css_class, string $reveal ): void {
	if ( '' === $text ) {
		return;
	}
	$html   = str_replace( '|', '<br>', preg_replace( '/\*([^*]+)\*/', '<em>$1</em>', esc_html( $text ) ) );
	$reveal = $reveal ? sprintf( ' data-reveal="%s"', esc_attr( $reveal ) ) : '';
	printf( '<%1$s class="%2$s"%3$s>%4$s</%1$s>', tag_escape( $tag ), esc_attr( $css_class ), $reveal, wp_kses( $html, array( 'em' => array(), 'br' => array() ) ) ); // phpcs:ignore WordPress.Security.EscapeOutput -- escaped above.
}

/**
 * Paragraphs, '- ' lists and '## ' subheads.
 */
function site_rich( string $text, string $level ): void {
	$out = '';
	foreach ( preg_split( '/\n+/', trim( $text ) ) as $line ) {
		$line = esc_html( trim( $line ) );
		$line = preg_replace( '/\*\*([^*]+)\*\*/', '<strong>$1</strong>', $line );
		if ( str_starts_with( $line, '- ' ) ) {
			$out .= '<li>' . substr( $line, 2 ) . '</li>';
		} elseif ( str_starts_with( $line, '## ' ) ) {
			$out .= "<{$level}>" . substr( $line, 3 ) . "</{$level}>";
		} elseif ( '' !== $line ) {
			$out .= "<p>{$line}</p>";
		}
	}
	$out = preg_replace( '/(?:<li>.*?<\/li>)+/', '<ul>$0</ul>', $out );
	echo '<div class="rich">' . wp_kses_post( $out ) . '</div>';
}

/**
 * Generative artwork bundled with the theme.
 */
function site_art( string $name, string $css_class ): void {
	$art = site_data( 'art' );
	printf( '<span class="%s" aria-hidden="true">%s</span>', esc_attr( $css_class ), $art[ $name ] ?? $art['hero'] ); // phpcs:ignore WordPress.Security.EscapeOutput -- bundled artwork.
}

/**
 * One-off signature section, shipped with the theme and not editable as markup.
 */
function site_bespoke( string $key ): void {
	$sections = site_data( 'signatures' );
	echo str_replace( '%THEME%', esc_url( get_theme_file_uri() ), $sections[ $key ] ?? '' ); // phpcs:ignore WordPress.Security.EscapeOutput -- bundled and sanitised at build time.
}

/**
 * Enquiry form. Delivery goes to the endpoint set in Settings > General, or opens the visitor's email app.
 */
function site_form( $form, string $id ): void {
	$info     = site_info();
	$endpoint = get_option( 'site_form_endpoint', '' );
	ob_start();
	site_icon( 'arrow-right' );
	$arrow  = ob_get_clean();
	$fields   = ! empty( $form['fields'] ) ? $form['fields'] : site_data( 'form' );
	printf( '<form class="form" method="post" action="%1$s" data-endpoint="%1$s" data-mail="%2$s">', esc_url( $endpoint ? $endpoint : '#' ), esc_attr( $info['email'] ) );
	foreach ( $fields as $field ) {
		$field_id = "{$id}-{$field['name']}";
		$required = ! empty( $field['required'] ) ? ' required' : '';
		$wide     = 'textarea' === $field['type'] || ! empty( $field['wide'] ) ? ' full' : '';
		printf( '<div class="f%s"><label for="%s">%s</label>', esc_attr( $wide ), esc_attr( $field_id ), esc_html( $field['label'] . ( $required ? '' : ' (optional)' ) ) );
		if ( 'textarea' === $field['type'] ) {
			printf( '<textarea id="%1$s" name="%2$s" aria-describedby="%1$s-err"%3$s></textarea>', esc_attr( $field_id ), esc_attr( $field['name'] ), esc_attr( $required ) );
		} elseif ( 'select' === $field['type'] ) {
			printf( '<select id="%1$s" name="%2$s" aria-describedby="%1$s-err"%3$s><option value="">Please choose</option>', esc_attr( $field_id ), esc_attr( $field['name'] ), esc_attr( $required ) );
			foreach ( $field['options'] ?? array() as $option ) {
				printf( '<option>%s</option>', esc_html( $option ) );
			}
			echo '</select>';
		} else {
			printf( '<input type="%1$s" id="%2$s" name="%3$s" aria-describedby="%2$s-err"%4$s>', esc_attr( $field['type'] ), esc_attr( $field_id ), esc_attr( $field['name'] ), esc_attr( $required ) );
		}
		printf( '<span class="err" id="%s-err" role="alert"></span></div>', esc_attr( $field_id ) );
	}
	/* translators: %s: brand name. */
	$consent = sprintf( __( 'I agree to %s using these details to answer my enquiry. I can withdraw this at any time.', 'site' ), $info['brand'] );
	printf(
		'<p class="trap" aria-hidden="true"><label for="%1$s-website">Leave this empty</label><input id="%1$s-website" name="website" tabindex="-1" autocomplete="off"></p><div class="f full"><label class="agree" for="%1$s-agree"><input type="checkbox" id="%1$s-agree" name="consent" value="yes" required aria-describedby="%1$s-agree-err"><span>%2$s <a href="%3$s">Privacy notice</a></span></label><span class="err" id="%1$s-agree-err" role="alert"></span></div><div class="full"><button class="btn primary" type="submit" data-event="form_submit">%4$s%5$s</button></div><p class="status full" role="status"></p></form>',
		esc_attr( $id ),
		esc_html( $consent ),
		esc_url( home_url( '/privacy/' ) ),
		esc_html( $form['submit'] ?? __( 'Send enquiry', 'site' ) ),
		$arrow // phpcs:ignore WordPress.Security.EscapeOutput -- bundled icon.
	);
}
"""

BLOCKS = r"""<?php
/**
 * Registers every section in /blocks and the editor form that edits them.
 *
 * @package Site
 */

defined( 'ABSPATH' ) || exit;

add_action(
	'init',
	static function () {
		wp_register_script(
			'site-editor',
			get_theme_file_uri( 'assets/editor.js' ),
			array( 'wp-blocks', 'wp-element', 'wp-components', 'wp-block-editor', 'wp-server-side-render' ),
			wp_get_theme()->get( 'Version' ),
			true
		);
		foreach ( glob( get_theme_file_path( 'blocks/*/block.json' ) ) as $file ) {
			register_block_type( dirname( $file ) );
		}
		register_post_meta(
			'page',
			'site_description',
			array(
				'type'          => 'string',
				'single'        => true,
				'show_in_rest'  => true,
				'auth_callback' => static fn() => current_user_can( 'edit_pages' ),
			)
		);
		register_setting(
			'general',
			'site_form_endpoint',
			array(
				'type'              => 'string',
				'sanitize_callback' => 'esc_url_raw',
				'default'           => '',
			)
		);
	}
);

add_action(
	'admin_init',
	static function () {
		add_settings_field(
			'site_form_endpoint',
			__( 'Form delivery address (https)', 'site' ),
			static function () {
				printf( '<input name="site_form_endpoint" type="url" class="regular-text" value="%s">', esc_attr( get_option( 'site_form_endpoint', '' ) ) );
			},
			'general'
		);
	}
);

add_filter(
	'block_categories_all',
	static fn( $categories ) => array_merge(
		array(
			array(
				'slug'  => 'site',
				'title' => __( 'Site sections', 'site' ),
			),
		),
		$categories
	)
);

add_action(
	'enqueue_block_editor_assets',
	static function () {
		wp_add_inline_script( 'site-editor', 'window.siteSections = ' . wp_json_encode( site_data( 'schema' ) ) . ';', 'before' );
	}
);
"""

IMPORT = r"""<?php
/**
 * Creates the pages on first activation. Existing pages are never touched.
 *
 * @package Site
 */

defined( 'ABSPATH' ) || exit;

add_action(
	'after_switch_theme',
	static function () {
		// add_option is atomic, so two requests arriving together cannot both import.
		if ( ! add_option( 'site_imported', time(), '', false ) ) {
			return;
		}
		foreach ( site_data( 'pages' ) as $page ) {
			$slug = trim( $page['path'], '/' );
			$slug = '' === $slug ? 'home' : $slug;
			if ( get_page_by_path( $slug ) ) {
				continue;
			}
			$markup = '';
			foreach ( $page['sections'] as $section ) {
				$attributes = array(
					'sectionId' => $section['id'],
					'tone'      => $section['tone'],
					'content'   => $section['content'],
				);
				$markup    .= sprintf( "<!-- wp:site/%s %s /-->\n", $section['type'], serialize_block_attributes( $attributes ) );
			}
			wp_insert_post(
				array(
					'post_type'    => 'page',
					'post_status'  => 'draft',
					'post_title'   => $page['label'],
					'post_name'    => $slug,
					'post_content' => wp_slash( $markup ),
					'meta_input'   => array(
						'site_description' => $page['description'],
						'_site_imported'   => $slug,
					),
				)
			);
		}
	}
);

/**
 * Imported pages that are still drafts.
 */
function site_drafts(): array {
	return get_posts(
		array(
			'post_type'   => 'page',
			'post_status' => 'draft',
			'numberposts' => 50,
			'meta_key'    => '_site_imported', // phpcs:ignore WordPress.DB.SlowDBQuery -- one admin screen, a handful of pages.
		)
	);
}

// The home page becomes the front page only once it is live, so activating the theme never takes a site down.
add_action(
	'transition_post_status',
	static function ( $new_status, $old_status, $post ) {
		if ( 'publish' === $new_status && 'home' === get_post_meta( $post->ID, '_site_imported', true ) && 'posts' === get_option( 'show_on_front' ) ) {
			update_option( 'show_on_front', 'page' );
			update_option( 'page_on_front', $post->ID );
		}
	},
	10,
	3
);

add_action(
	'admin_notices',
	static function () {
		$count = current_user_can( 'publish_pages' ) ? count( site_drafts() ) : 0;
		if ( ! $count ) {
			return;
		}
		printf(
			'<div class="notice notice-info"><p>%s</p><p><a class="button button-primary" href="%s">%s</a></p></div>',
			esc_html( sprintf( /* translators: %d: number of pages. */ _n( '%d page from your new site is ready as a draft. Review it, then publish.', '%d pages from your new site are ready as drafts. Review them, then publish.', $count, 'site' ), $count ) ),
			esc_url( wp_nonce_url( admin_url( 'admin-post.php?action=site_publish' ), 'site_publish' ) ),
			esc_html__( 'Publish the site', 'site' )
		);
	}
);

add_action(
	'admin_post_site_publish',
	static function () {
		check_admin_referer( 'site_publish' );
		if ( ! current_user_can( 'publish_pages' ) ) {
			wp_die( esc_html__( 'You cannot publish pages.', 'site' ) );
		}
		foreach ( site_drafts() as $draft ) {
			wp_publish_post( $draft );
		}
		wp_safe_redirect( admin_url( 'edit.php?post_type=page' ) );
		exit;
	}
);
"""

EDITOR = r"""/* Editor form for every section: fields come from the same schema the site was built with. */
( ( { blocks, element, components, blockEditor, serverSideRender: ServerSideRender } ) => {
	const { createElement: el, Fragment } = element;
	const { PanelBody, TextControl, TextareaControl, SelectControl, ToggleControl, Button } = components;
	const tones = [ 'base', 'tint', 'accent', 'second', 'deep' ].map( ( value ) => ( { label: value, value } ) );
	const title = ( key ) => key.charAt( 0 ).toUpperCase() + key.slice( 1 );

	const field = ( key, spec, value, onChange ) => {
		const label = title( key );
		if ( spec === 'bool' ) return el( ToggleControl, { key, label, checked: !! value, onChange } );
		if ( spec === 'link' ) {
			const link = value || {};
			return el( Fragment, { key },
				el( TextControl, { label: `${ label } label`, value: link.label || '', onChange: ( v ) => onChange( { ...link, label: v } ) } ),
				el( TextControl, { label: `${ label } address`, value: link.href || '', onChange: ( v ) => onChange( { ...link, href: v } ) } ) );
		}
		if ( typeof spec === 'object' ) return list( key, spec, value || [], onChange );
		if ( spec.startsWith( 'image' ) ) {
			return el( blockEditor.MediaUploadCheck, { key }, el( blockEditor.MediaUpload, {
				allowedTypes: [ 'image' ], value, onSelect: ( media ) => onChange( String( media.id ) ),
				render: ( { open } ) => el( Button, { variant: 'secondary', onClick: open }, `Change ${ key }` ),
			} ) );
		}
		if ( [ 'form', 'art' ].includes( spec ) ) return null;
		const long = spec.startsWith( 'rich' ) || Number( spec.split( ':' )[ 1 ] ) > 90;
		return el( long ? TextareaControl : TextControl, { key, label, value: value || '', onChange } );
	};

	const list = ( key, spec, items, onChange ) => el( Fragment, { key },
		items.map( ( item, index ) => el( PanelBody, { key: index, title: `${ title( key ) } ${ index + 1 }`, initialOpen: false },
			Object.entries( spec.list ).map( ( [ name, kind ] ) => field( name, kind, item[ name ], ( v ) => onChange( items.map( ( x, i ) => ( i === index ? { ...x, [ name ]: v } : x ) ) ) ) ),
			items.length > spec.min && el( Button, { isDestructive: true, onClick: () => onChange( items.filter( ( _, i ) => i !== index ) ) }, 'Remove' ) ) ),
		items.length < spec.max && el( Button, { variant: 'secondary', onClick: () => onChange( [ ...items, {} ] ) }, `Add to ${ key }` ) );

	Object.entries( window.siteSections || {} ).forEach( ( [ name, fields ] ) => {
		blocks.registerBlockType( `site/${ name }`, {
			edit: ( { attributes, setAttributes } ) => el( 'div', blockEditor.useBlockProps(),
				el( blockEditor.InspectorControls, {}, el( PanelBody, { title: 'Content' },
					el( SelectControl, { label: 'Tone', value: attributes.tone, options: tones, onChange: ( tone ) => setAttributes( { tone } ) } ),
					Object.entries( fields ).map( ( [ key, spec ] ) => field( key, spec, attributes.content?.[ key ], ( v ) => setAttributes( { content: { ...attributes.content, [ key ]: v } } ) ) ) ) ),
				el( ServerSideRender, { block: `site/${ name }`, attributes } ) ),
			save: () => null,
		} );
	} );
} )( window.wp );
"""


def schema(fields: dict) -> dict:
    return {k.rstrip("?"): ({"list": schema(v["list"]), "min": v["min"], "max": v["max"]} if isinstance(v, dict) else v) for k, v in fields.items()}


async def export(site: Site, build: Path, out: Path) -> None:
    site = static.whole(site) if site.exact else site
    w = lambda rel, text: ((out / rel).parent.mkdir(parents=True, exist_ok=True), (out / rel).write_text(text))
    for name in ("fonts", "media", "img"):
        if (build / name).exists():
            shutil.copytree(build / name, out / "assets" / name)
    shutil.copy(static.STATIC / "site.js", out / "assets/site.js")
    families = await static.families_for(site)
    # WordPress adds its own gaps and wrappers around blocks; the design brings its own.
    w("assets/site.css", static.stylesheet(site, families).replace(static.WIRE, "") + "\n.wp-block-template-part{display:contents}.wp-site-blocks>*,.wp-site-blocks>*+*,main.wp-block-group>*,.entry-content>*,.entry-content>*+*{margin-block:0}main figure{margin:0}\n")
    w("assets/editor.js", EDITOR)
    look = " ".join(f'data-{k}="{v}"' for k, v in site.direction["look"].items())
    w("style.css", f"/*\nTheme Name: {site.brand}\nDescription: Block theme for {site.brand}.\nVersion: 1.0.0\nRequires at least: 6.5\nRequires PHP: 8.0\nText Domain: site\n*/\n")
    w("functions.php", FUNCTIONS.replace("require_once __DIR__ . '/inc/template-tags.php';", f"define( 'SITE_LOOK', '{look}' );\ndefine( 'SITE_LANG', '{site.locale}' );\n\nrequire_once __DIR__ . '/inc/template-tags.php';"))
    w("inc/template-tags.php", TAGS)
    w("inc/blocks.php", BLOCKS)
    w("inc/import.php", IMPORT)
    used = sorted({s.type for p in site.pages for s in p.sections})
    for name in used:
        w(f"blocks/{name}/block.json", json.dumps({"$schema": "https://schemas.wp.org/trunk/block.json", "apiVersion": 3, "name": f"site/{name}", "title": name.replace("-", " ").title(), "category": "site", "description": library.SECTIONS[name]["use"],
                                                   "attributes": {"content": {"type": "object", "default": {}}, "tone": {"type": "string", "default": "base"}, "sectionId": {"type": "string"}},
                                                   "supports": {"html": False, "anchor": False}, "editorScript": "site-editor", "render": "file:./render.php"}, indent=2))
        w(f"blocks/{name}/render.php", comp.php(name))
    kit = static.Kit(site, site.pages[0], "/media/", "/")
    pages = nextjs.page_rows(site, kit)
    signatures, themed = {}, static.Kit(site, site.pages[0], "%THEME%/assets/media/", "/")
    for p, row in zip(site.pages, pages):
        for s, r in zip(p.sections, row["sections"]):
            if s.type == "bespoke":
                signatures[s.id] = PIC.sub(lambda m: themed.pic(m.group(1), "pic", pic_sizes(m), bool(m.group(3))), s.content["html"])
                r["content"] = {"html": s.id}
    for name, value in (("site", nextjs.site_info(site, kit)), ("pages", pages), ("media", nextjs.media_rows(site, kit)), ("icons", nextjs.icon_rows(site)), ("art", nextjs.art_rows(site)),
                        ("schema", {n: schema(library.SECTIONS[n]["fields"]) for n in used}), ("form", static.DEFAULT_FIELDS), ("signatures", signatures)):
        w(f"content/{name}.json", json.dumps(value, indent=1, ensure_ascii=False))
    tones = color.tones(site.direction["palette"])
    palette = [{"slug": k, "name": k.title(), "color": v["bg"]} for k, v in tones.items()] + [{"slug": "ink", "name": "Ink", "color": tones["base"]["fg"]}]
    w("theme.json", json.dumps({"$schema": "https://schemas.wp.org/trunk/theme.json", "version": 3, "settings": {"appearanceTools": True, "spacing": {"blockGap": False}, "color": {"palette": palette, "custom": False, "defaultPalette": False}, "typography": {"customFontSize": False, "fontFamilies": [
        {"slug": r, "name": f["family"], "fontFamily": f"'{f['family']}', {f['generic']}"} for r, f in families.items()]}, "layout": {"contentSize": "46rem", "wideSize": "84rem"}}, "styles": {"spacing": {"blockGap": "0", "padding": {"top": "0", "right": "0", "bottom": "0", "left": "0"}}, "color": {"background": tones["base"]["bg"], "text": tones["base"]["fg"]}}}, indent=2))
    head = static.header(site, site.pages[0], kit)
    foot = static.footer(site, site.pages[0], kit)
    if site.exact:  # the design's own header and footer are sections of every page
        head, foot = '<a class="skip" href="#main">Skip to content</a>', ""
    if site.logo:
        head = head.replace('src="/media/', 'src="%THEME%/assets/media/')
    w("parts/header.html", f"<!-- wp:html -->\n{head}\n<!-- /wp:html -->\n")
    w("parts/footer.html", f"<!-- wp:html -->\n{foot}\n<!-- /wp:html -->\n")
    shell = '<!-- wp:template-part {"slug":"header","tagName":"div"} /-->\n<!-- wp:group {"tagName":"main","anchor":"main"} -->\n<main class="wp-block-group" id="main"><!-- wp:post-content /--></main>\n<!-- /wp:group -->\n<!-- wp:template-part {"slug":"footer","tagName":"div"} /-->\n'
    for name in ("index", "page", "front-page"):
        w(f"templates/{name}.html", shell)
    w("README.md", f"# {site.brand} block theme\n\nUpload `theme-upload.zip` under Appearance > Themes > Add New, then activate it. Pages are created as drafts and existing pages are never changed. Review them, then use the Publish the site button at the top of the dashboard: the home page becomes the front page at that moment. Each section is a block: select it and edit its content in the sidebar.\n")
