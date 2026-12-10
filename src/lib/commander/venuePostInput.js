/**
 * Bounds for a room's public posts (2026-12-10, security leftovers).
 * `commander_venue_posts` are shown on the room's public page; content had no
 * length bound and image/video addresses took any scheme. The post type is
 * bounded by the table's CHECK constraint.
 */
import { fieldsError } from './inputBounds';

export const MAX_VENUE_POST_CONTENT = 5000;
export const MAX_VENUE_POST_IMAGES = 10;

/** Message for the first bad field, or null. `partial` skips the content requirement. */
export function venuePostInputError(body, { partial = false } = {}) {
  return fieldsError(body, {
    content: { type: 'text', max: MAX_VENUE_POST_CONTENT, required: !partial, label: 'Post Content' },
    post_type: { type: 'text', max: 40, label: 'Post Type' },
    image_urls: { type: 'urls', maxItems: MAX_VENUE_POST_IMAGES, label: 'Images' },
    video_url: { type: 'url', label: 'Video' },
  });
}
