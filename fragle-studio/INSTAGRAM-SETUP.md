# Connecting Instagram (for auto-posting later)

Instagram only lets apps post through its official API, and only to **Professional** accounts. Here's the one-time setup. Hungarian menu names are in brackets.

## 1. Switch play_fragle to a Professional account (2 minutes, on your phone)
Profile → ☰ → **Settings and activity** (Beállítások és tevékenység) → **Account type and tools** (Fióktípus és eszközök) → **Switch to professional account** (Váltás professzionális fiókra).
- Pick **Creator** (Alkotó) and the category **Video game** (Videojáték) or **Entertainment website**.
- This is free and reversible, and it gives you Reel stats too.

## 2. Link a Facebook Page (needed by Meta's API)
- At facebook.com/pages/create, make a Page called **Fragle**. It can stay empty.
- In Instagram: Settings → **Accounts Center** (Fiókközpont) → add your Facebook account, then connect the Page to play_fragle.

## 3. Easiest option: schedule in Meta Business Suite (free, no code)
business.facebook.com → **Planner** → Create Reel. Upload videos from Fragle Studio (use the Download button) and paste the caption with Copy. You can queue a week of Reels in about 10 minutes.

## 4. Full auto-posting from Fragle Studio (phase 2)
1. developers.facebook.com → **My Apps → Create app** → choose a "Business" type app named Fragle Studio.
2. Add the **Instagram** product, with "API setup with Facebook login".
3. In the Graph API Explorer, generate a token with these permissions: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `business_management`.
4. Exchange it for a **long-lived token** (it lasts 60 days, and Studio can refresh it).
5. Paste the token into Fragle Studio's settings. I'll add a **Schedule** button that posts one to two Reels a day automatically.

Never paste the token into a chat. It goes only into the app on your PC.
