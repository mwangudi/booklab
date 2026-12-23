// The login screen carousel. Slides are managed in Administration -> Login
// screen; the pictures themselves are served from the API by id.

export interface PromoSlide {
  id: number;
  title: string | null;
  subtitle: string | null;
  sortOrder: number;
  active?: boolean;
  /** updatedAt in ms — appended to the image URL so a replaced picture is picked up. */
  v: number;
}

/**
 * Until this day the sign-in screen shows only the holiday cards in public/promo/season/
 * (11 January 2027, local midnight). Move it, or set it in the past, to change that.
 */
export const SEASON_UNTIL = new Date(2027, 0, 11);
export const inSeason = () => Date.now() < SEASON_UNTIL.getTime();

/** Shown when no slides have been set up yet, or the server can't be reached. */
export const FALLBACK_SLIDE: PromoSlide = {
  id: 0,
  title: 'For Quality, For You',
  subtitle:
    'Books, textbooks, exercise & story books, stationery and lab equipment — across our Luanda, Kapsabet and Mumias branches.',
  sortOrder: 0,
  v: 0,
};

export function slideImageUrl(slide: PromoSlide): string {
  return slide.id === 0 ? '/promo/booklab.jpeg' : `/api/promo/${slide.id}/image?v=${slide.v}`;
}
