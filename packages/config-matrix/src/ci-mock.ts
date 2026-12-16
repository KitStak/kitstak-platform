/** Session and synthetic fixture data provided to each app's independent HTTP mock. */
export interface MockRequest {
  url: URL;
  email: string;
  org: string;
  init: RequestInit;
  records: Record<string, string>;
}
