# naimat-news

Collects UAE news for the Naimat Real Estate dashboard's News tab.

Every 2 hours, a GitHub Actions job (`.github/workflows/update-news.yml`) runs
`scripts/fetch-news.mjs`. The script reads the official RSS feeds of Gulf News,
The National and Khaleej Times and keeps UAE stories that help make the case for
Dubai property: real estate, visas, infrastructure, the economy, tech,
education, health, tourism and quality of life. It saves them as `news.json` on
the `news-data` branch.

The dashboard reads that file from:

https://raw.githubusercontent.com/bizgatebusinesssetup/naimat-news/news-data/news.json

This repo is public so that browsers can read that file. It holds no dashboard
code and no secrets.

To update the news by hand, open **Actions → Update UAE news → Run workflow**.
