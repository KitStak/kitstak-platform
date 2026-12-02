import Link from 'next/link';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { ROUTES } from '@/components/site-links';
import styles from './not-found.module.css';

export default function NotFound() {
  return (
    <>
      <Header />
      <main id="main">
        <section id="top" className={styles.band}>
          <div className="container">
            <h1 className={styles.title}>Page not found</h1>
            <p className={styles.lead}>That address is not on kitstak.com.</p>
            <ul className={styles.links}>
              <li>
                <Link href={ROUTES.home}>Home</Link>
              </li>
              <li>
                <Link href={ROUTES.products}>Products</Link>
              </li>
              <li>
                <Link href={ROUTES.contact}>Contact</Link>
              </li>
            </ul>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
