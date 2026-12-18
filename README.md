# RMCG client check-in portal

Online coaching portal for Reece McGinley Online Coaching.

- **Clients** fill in their goals when they first sign in, log daily check-ins (food, weight, steps, sleep, mood), track their goal and any deadline, and upload private progress photos.
- **Reece (coach)** sees every client: the check-in tracker, goal countdowns and "behind pace" flags, charts, notes, WhatsApp messages, and before/after photo comparisons.

Built the same way as the Movement portal: **Supabase** (database, sign-in emails, photo storage) and **GitHub Pages** (hosting). Both free at this size.

## Setup (about an hour, one time)

It's the same process as Movement, with a separate Supabase project and GitHub repository so the two businesses never share data.

1. **Supabase project.** Create a new project (London region). In **SQL Editor**, run all of `supabase/schema.sql`. That also creates the private photo storage.
2. **Lock down sign-in.** Go to **Authentication**, then **Sign In / Providers**, and turn off **Allow new users to sign up**.
3. **Emails.** Connect Resend under **Authentication**, **Emails**, **SMTP Settings** (sender e.g. `noreply@yourdomain`, name `Reece McGinley Coaching`). Then paste the three files from `supabase/email-templates/` into the **Magic Link**, **Confirm signup** and **Invite user** templates. Set **Rate Limits** to about 100 emails an hour.
4. **Keys.** Paste the Project URL and **publishable** key into `config.js`.
5. **Invite function.** Go to **Edge Functions**, then **Deploy a new function**, then **Via Editor**. Name it `invite-member` and paste `supabase/functions/invite-member/index.ts`.
6. **Hosting.** Upload this folder to a new GitHub repository, then turn on **Settings**, then **Pages** (branch `main`, root). Optionally add a custom domain, e.g. `portal.reecemcginley.co.uk`.
7. **Supabase URLs.** Go to **Authentication**, then **URL Configuration**, and set the Site URL and Redirect URL to the portal address.
8. **Make Reece the coach.** Invite his email (**Authentication**, then **Users**, then **Add user**, then **Send invitation**), then run:
   ```sql
   update public.profiles set role = 'admin', full_name = 'Reece McGinley' where email = 'reece@example.com';
   ```

## Branding

- `logo.png`: the logo (wide, transparent background).
- `config.js`: business name, coach's first name, tagline.
- Top of `styles.css`: colours (`--brand` is the RMCG blue).

## Photo storage

Photos are resized on the phone (to about 1600px, a few hundred KB) before upload. They are stored privately: each client can only see their own, and the coach can see everyone's. Supabase's free plan includes 1 GB of file storage, which is roughly 3,000 to 4,000 photos.
