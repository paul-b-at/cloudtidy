import { Closing } from '@/components/closing';
import { Features } from '@/components/features';
import { Footer } from '@/components/footer';
import { Hero } from '@/components/hero';
import { Local } from '@/components/local';
import { More } from '@/components/more';
import { Nav } from '@/components/nav';
import { Peek } from '@/components/peek';
import { Questions } from '@/components/questions';
import { Start } from '@/components/start';
import { Steps } from '@/components/steps';
import { Views } from '@/components/views';

export default function Page() {
  return (
    <>
      <Nav />
      <main>
        <Hero />
        <Features />
        <Views />
        <Peek />
        <Local />
        <More />
        <Steps />
        <Start />
        <Questions />
        <Closing />
      </main>
      <Footer />
    </>
  );
}
