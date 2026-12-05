import Link from 'next/link';
import { ArticleCard } from '../articles/article-card';
import { ARTICLES } from '../articles/articles-content';
import { ROUTES } from '../site-links';
import styles from './home.module.css';

/** The three guides most visitors start with. Each slug is checked by src/components/home/home.test.ts. */
export const HOME_ARTICLE_SLUGS = ['one-stack-vs-many-tools', '3pl-billing-guide', 'profit-by-job'] as const;

export function ResourcesRow() {
  const articles = HOME_ARTICLE_SLUGS.map((slug) => ARTICLES.find((a) => a.slug === slug)).filter(
    (a): a is (typeof ARTICLES)[number] => a !== undefined,
  );
  return (
    <section id="resources" className={`section ${styles.resources}`} aria-labelledby="resources-heading">
      <div className="container">
        <div className={styles.head}>
          <div>
            <p className={styles.eyebrow} data-reveal>
              Resources
            </p>
            <h2 id="resources-heading" className="h2" data-reveal>
              Guides for warehouses, 3PLs and job shops.
            </h2>
          </div>
          <div className={styles.headLinks} data-reveal>
            <Link href={ROUTES.articles} className="text-link">
              All articles
            </Link>
            <Link href={ROUTES.docs} className="text-link">
              Docs
            </Link>
          </div>
        </div>
        <div className={styles.cards}>
          {articles.map((article) => (
            <div key={article.slug} data-reveal>
              <ArticleCard article={article} headingLevel={3} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
