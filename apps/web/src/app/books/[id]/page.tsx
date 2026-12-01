'use client';
export const dynamic = 'force-dynamic';

import { useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { BookOpen, Star, ArrowLeft, Heart, Share2, CheckCircle, Wallet, CreditCard, ChevronDown, ChevronUp } from 'lucide-react';
import MarketingNav from '@/components/MarketingNav';
import { getToken as getFreshToken } from '@/lib/auth';
import { API_URL } from '@/lib/config';
import BookCover from '@/components/covers/BookCover';
import { ReadingProgressApi, type BookProgress } from '@/lib/reading-progress';
import ReadingProgressBar from '@/components/reading/ReadingProgressBar';
import MarkAsReadButton from '@/components/reading/MarkAsReadButton';
import ChapterEndSentinel from '@/components/reading/ChapterEndSentinel';
import Avatar from '@/components/Avatar';



export default function PublicBookPage() {
  const params = useParams();
  const router = useRouter();
  const bookId = params.id as string;
  const [book, setBook] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [following, setFollowing] = useState(false);
  const [followCount, setFollowCount] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [buying, setBuying] = useState(false);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [alreadyOwned, setAlreadyOwned] = useState(false);
  const [shareLink, setShareLink] = useState('');
  const [shareCopied, setShareCopied] = useState(false);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [affiliateCode, setAffiliateCode] = useState('');
  const [expandedChapter, setExpandedChapter] = useState<string | null>(null);
  // Null until loaded, and stays null for readers without full access.
  const [progress, setProgress] = useState<BookProgress | null>(null);
  const progressRequest = useRef(0);
  // Chapters the reader marked unread during this visit. Auto-marking stays
  // off for them until the page is reloaded, so it can't undo their choice.
  const [noAutoMark, setNoAutoMark] = useState<Set<string>>(new Set());

  useEffect(() => {
    // Capture affiliate code from URL
    const urlParams = new URLSearchParams(window.location.search);
    const ref = urlParams.get('ref');
    if (ref) {
      localStorage.setItem('ub_ref', ref);
      setAffiliateCode(ref);
      fetch(`${API_URL}/api/payments/affiliate/click/${ref}`, { method: 'POST' });
    } else {
      const stored = localStorage.getItem('ub_ref');
      if (stored) setAffiliateCode(stored);
    }

    const initAuth = async () => {
      try {
        const token = await getFreshToken();
        if (!token) {
          setIsLoggedIn(false);
          setAuthChecked(true);
          return;
        }
        setIsLoggedIn(true);
        const [balRes, libRes] = await Promise.all([
          fetch(`${API_URL}/api/payments/balance`, { headers: { Authorization: `Bearer ${token}` } }),
          fetch(`${API_URL}/api/marketplace/library`, { headers: { Authorization: `Bearer ${token}` } }),
        ]);
        if (balRes.ok) setCreditBalance((await balRes.json()).balance);
        if (libRes.ok) {
          const lib = await libRes.json();
          setAlreadyOwned(lib.some((p: any) => p.publishedBook?.bookId === bookId || p.bookId === bookId));
        }
        setAuthChecked(true);
      } catch (e) {
        setAuthChecked(true);
      }
    };

    initAuth();
    fetchBook();
  }, [bookId]);

  // Re-fetch book once auth is checked so we send token for chapter unlocking
  useEffect(() => {
    if (authChecked) fetchBook();
  }, [authChecked]);

  // Progress is only tracked for readers who can open every chapter. Re-runs
  // after a purchase, when the refetched book comes back with hasAccess.
  const hasAccess = !!book?.hasAccess;
  useEffect(() => {
    if (!isLoggedIn || !hasAccess) { setProgress(null); return; }
    ReadingProgressApi.getBookProgress(bookId)
      .then(setProgress)
      .catch(() => setProgress(null));
  }, [isLoggedIn, hasAccess, bookId]);

  const readChapterIds = new Set(progress?.readChapterIds ?? []);

  const handleSetChapterRead = async (chapterId: string, isRead: boolean) => {
    if (!progress || readChapterIds.has(chapterId) === isRead) return;
    const previous = progress;
    // Update the bar straight away; the server's answer replaces it.
    setProgress({
      ...progress,
      readCount: progress.readCount + (isRead ? 1 : -1),
      readChapterIds: isRead
        ? [...progress.readChapterIds, chapterId]
        : progress.readChapterIds.filter((id) => id !== chapterId),
    });
    const requestId = ++progressRequest.current;
    try {
      const updated = await ReadingProgressApi.setChapterRead(bookId, chapterId, isRead);
      // Ignore a slow response if the reader has clicked again since.
      if (requestId === progressRequest.current) setProgress(updated);
    } catch {
      if (requestId === progressRequest.current) setProgress(previous);
    }
  };

  // The button: a manual "unread" also switches auto-marking off for that chapter.
  const handleToggleChapterRead = (chapterId: string, isRead: boolean) => {
    if (!isRead) setNoAutoMark((prev) => new Set(prev).add(chapterId));
    handleSetChapterRead(chapterId, isRead);
  };

  const canAutoMark = (chapterId: string) =>
    !!progress && !readChapterIds.has(chapterId) && !noAutoMark.has(chapterId);

  const fetchBook = async () => {
    try {
      const token = await getFreshToken();
      const headers: any = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${API_URL}/api/marketplace/books/${bookId}`, { headers });
      if (!res.ok) throw new Error('Book not found');
      const data = await res.json();
      setBook(data);
      setFollowCount(data.book?.follows?.length || 0);
      if (data.hasAccess) setAlreadyOwned(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFollow = async () => {
    const token = await getFreshToken();
    if (!token) { router.push('/auth/login'); return; }
    const res = await fetch(`${API_URL}/api/marketplace/books/${bookId}/follow`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const data = await res.json();
      setFollowing(data.following);
      setFollowCount(prev => data.following ? prev + 1 : prev - 1);
    }
  };

  const handleBuyWithCard = async () => {
    setBuying(true);
    try {
      const token = await getFreshToken();
      if (!token) { router.push('/auth/login'); return; }
      const res = await fetch(`${API_URL}/api/payments/buy-book/card`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bookId, affiliateCode: affiliateCode || undefined }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.message || 'Payment failed');
      }
      const { url } = await res.json();
      if (url) window.location.href = url;
    } catch (err: any) {
      alert(err.message);
    } finally {
      setBuying(false);
    }
  };

  const handleBuyWithCredits = async () => {
    const price = book?.price || 0;
    setBuying(true);
    try {
      const token = await getFreshToken();
      if (!token) { router.push('/auth/login'); return; }
      const res = await fetch(`${API_URL}/api/payments/buy-book/credits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bookId, affiliateCode: affiliateCode || undefined }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.message || 'Purchase failed');
      }
      localStorage.removeItem('ub_ref');
      setAlreadyOwned(true);
      await fetchBook();
      // A free book is usually added in order to keep reading right here.
      if (price > 0) router.push('/library');
    } catch (err: any) {
      alert(err.message);
    } finally {
      setBuying(false);
    }
  };

  const handleGetShareLink = async () => {
    if (!isLoggedIn) { router.push('/auth/login'); return; }
    setGeneratingLink(true);
    try {
      const token = await getFreshToken();
      const res = await fetch(`${API_URL}/api/payments/affiliate/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bookId }),
      });
      if (res.ok) {
        const data = await res.json();
        setShareLink(`${window.location.origin}/books/${bookId}?ref=${data.code}`);
      }
    } catch (e) {}
    setGeneratingLink(false);
  };

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = await getFreshToken();
    if (!token) { router.push('/auth/login'); return; }
    const res = await fetch(`${API_URL}/api/marketplace/books/${bookId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ rating, comment }),
    });
    if (res.ok) { setReviewing(false); fetchBook(); }
  };

  const getAvgRating = () => {
    if (!book?.reviews?.length) return null;
    return (book.reviews.reduce((acc: number, r: any) => acc + r.rating, 0) / book.reviews.length).toFixed(1);
  };

  if (loading) return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center">
      <div className="text-white text-xl">Loading book...</div>
    </div>
  );

  if (error || !book) return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center">
      <div className="text-center">
        <div className="text-red-400 text-xl mb-4">{error || 'Book not found'}</div>
        <Link href="/books" className="text-blue-400 hover:text-blue-300">Browse Books</Link>
      </div>
    </div>
  );

  // Contents entries and footnotes point at ids that may sit in another section,
  // and only the open section is in the page.
  const followBookLink = (e: React.MouseEvent<HTMLDivElement>) => {
    const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
    if (!href?.startsWith('#')) return;
    e.preventDefault();
    const id = href.slice(1);
    const all = [...(book.frontMatter ?? []), ...(book.book?.chapters ?? []), ...(book.backMatter ?? [])];
    const target = all.find((c: any) => c.content?.includes(`id="${id}"`));
    if (!target) return;
    setExpandedChapter(target.id);
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 50);
  };

  // Prefaces and appendices of imported books. Not counted as chapters.
  const renderMatter = (sections: any[] | undefined) =>
    !!sections?.length && (
      <div className="space-y-2">
        {sections.map((m: any) => (
          <div key={m.id} className="bg-slate-800/50 border border-slate-700 rounded-xl overflow-hidden">
            <button
              onClick={() => setExpandedChapter(expandedChapter === m.id ? null : m.id)}
              disabled={!m.content}
              className="w-full flex items-center justify-between p-4 hover:bg-slate-700/30 transition disabled:opacity-60"
            >
              <span className="text-slate-300 font-medium text-left">{m.content ? m.title : `🔒 ${m.title}`}</span>
              {expandedChapter === m.id ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
            </button>
            {expandedChapter === m.id && m.content && (
              <div className="p-6 border-t border-slate-700">
                <div className="book-reader" dir="auto" onClick={followBookLink} dangerouslySetInnerHTML={{ __html: m.content }} />
              </div>
            )}
          </div>
        ))}
      </div>
    );

  const avgRating = getAvgRating();
  // Set for books imported from a library: credited to the real author, who has no account.
  const source = book.book?.source;
  // Imported chapter titles carry their own numbering.
  const chapterLabel = (ch: any) => (source ? ch.title : `Chapter ${ch.number}: ${ch.title}`);
  const firstChapter = book.book?.chapters?.[0];
  const remainingChapters = book.book?.chapters?.slice(1);
  const price = book.price || 0;
  const hasEnoughCredits = creditBalance !== null && creditBalance >= price;

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <MarketingNav />

      <div className="max-w-5xl mx-auto px-6 py-10">
        <Link href="/books" className="flex items-center gap-2 text-slate-400 hover:text-white mb-8 w-fit">
          <ArrowLeft size={18} /> Back to Books
        </Link>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
          {/* Left: Book Info */}
          <div className="md:col-span-2 space-y-6">
            <div className="flex flex-col sm:flex-row gap-6">
              <BookCover
                url={book.book?.coverUrl}
                title={book.book?.title}
                iconSize={40}
                className="w-36 sm:w-44 shrink-0 rounded-lg shadow-2xl shadow-black/50 ring-1 ring-white/10"
              />
            <div className="min-w-0">
              <span className="text-xs bg-blue-900/50 text-blue-300 px-3 py-1 rounded-full border border-blue-700">
                {book.book?.genre}
              </span>
              <h1 className="text-3xl sm:text-4xl font-bold mt-3 break-words">{book.book?.title}</h1>
              {book.book?.subtitle && <p className="text-slate-400 text-lg mt-1">{book.book.subtitle}</p>}
              <div className="flex items-center gap-4 mt-3">
                {source ? (
                  <span className="text-slate-300 text-sm">by {book.book?.user?.name}</span>
                ) : (
                  <Link href={`/writers/${book.book?.user?.id}`} className="text-blue-400 hover:underline text-sm">
                    by {book.book?.user?.name}
                  </Link>
                )}
                {avgRating && (
                  <div className="flex items-center gap-1 text-yellow-400 text-sm">
                    <Star size={14} fill="currentColor" />
                    <span>{avgRating} ({book.reviews?.length} reviews)</span>
                  </div>
                )}
              </div>
            </div>
            </div>

            {/* Synopsis */}
            {book.book?.synopsis && (
              <div className="bg-slate-800/50 border border-slate-700 rounded-xl p-5">
                <h3 className="font-semibold mb-2 text-slate-300">About this book</h3>
                <p className="text-slate-300 leading-relaxed">{book.book.synopsis}</p>
              </div>
            )}

            {/* Reading progress — only for readers with full access */}
            {progress && (
              <ReadingProgressBar readCount={progress.readCount} totalChapters={progress.totalChapters} />
            )}

            {source?.notice && (
              <details className="bg-slate-800/50 border border-slate-700 rounded-xl p-4 text-sm text-slate-400">
                <summary className="cursor-pointer text-slate-300">Copyright notice and licence</summary>
                <div className="mt-3 space-y-2" dangerouslySetInnerHTML={{ __html: source.notice }} />
              </details>
            )}

            {renderMatter(book.frontMatter)}

            {/* First Chapter - Free Preview */}
            {firstChapter && (
              <div>
                <h3 className="font-semibold text-lg mb-3">
                  {book.hasAccess ? chapterLabel(firstChapter) : `Free Preview — ${chapterLabel(firstChapter)}`}
                </h3>
                <div className="bg-slate-800/50 border border-slate-700 rounded-xl overflow-hidden">
                  <button
                    onClick={() => setExpandedChapter(expandedChapter === firstChapter.id ? null : firstChapter.id)}
                    className="w-full flex items-center justify-between p-4 hover:bg-slate-700/30 transition"
                  >
                    <span className="text-blue-400 font-medium flex items-center gap-2">
                      {firstChapter.title}
                      {readChapterIds.has(firstChapter.id) && <CheckCircle size={16} className="text-green-400" aria-label="Read" />}
                    </span>
                    {expandedChapter === firstChapter.id ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                  </button>
                  {expandedChapter === firstChapter.id && firstChapter.content && (
                    <div className="p-6 border-t border-slate-700">
                      {progress && (
                        <MarkAsReadButton
                          chapterId={firstChapter.id}
                          isRead={readChapterIds.has(firstChapter.id)}
                          onToggle={handleToggleChapterRead}
                        />
                      )}
                      <div className="book-reader" dir="auto" onClick={followBookLink} dangerouslySetInnerHTML={{ __html: firstChapter.content }} />
                      <ChapterEndSentinel
                        enabled={canAutoMark(firstChapter.id)}
                        onReachEnd={() => handleSetChapterRead(firstChapter.id, true)}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Remaining Chapters */}
            {remainingChapters?.length > 0 && (
              <div>
                <h3 className="font-semibold text-lg mb-3">
                  {book.hasAccess
                    ? `${remainingChapters.length} More Chapter${remainingChapters.length > 1 ? 's' : ''}`
                    : `${remainingChapters.length} More Chapter${remainingChapters.length > 1 ? 's' : ''} — ${price === 0 ? 'Get the book free' : 'Purchase'} to Unlock`
                  }
                </h3>
                <div className="space-y-2">
                  {remainingChapters.map((ch: any) => (
                    <div key={ch.id}>
                      {book.hasAccess && ch.content ? (
                        <div className="bg-slate-800/50 border border-slate-700 rounded-xl overflow-hidden">
                          <button
                            onClick={() => setExpandedChapter(expandedChapter === ch.id ? null : ch.id)}
                            className="w-full flex items-center justify-between p-4 hover:bg-slate-700/30 transition"
                          >
                            <span className="text-blue-400 font-medium flex items-center gap-2">
                              {chapterLabel(ch)}
                              {readChapterIds.has(ch.id) && <CheckCircle size={16} className="text-green-400" aria-label="Read" />}
                            </span>
                            {expandedChapter === ch.id ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                          </button>
                          {expandedChapter === ch.id && (
                            <div className="p-6 border-t border-slate-700">
                              {progress && (
                                <MarkAsReadButton
                                  chapterId={ch.id}
                                  isRead={readChapterIds.has(ch.id)}
                                  onToggle={handleToggleChapterRead}
                                />
                              )}
                              <div className="book-reader" dir="auto" onClick={followBookLink} dangerouslySetInnerHTML={{ __html: ch.content }} />
                              <ChapterEndSentinel
                                enabled={canAutoMark(ch.id)}
                                onReachEnd={() => handleSetChapterRead(ch.id, true)}
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 bg-slate-800/30 border border-slate-700 rounded-lg px-4 py-3 opacity-60">
                          <span className="text-slate-500">🔒</span>
                          <span className="text-slate-400 text-sm">{chapterLabel(ch)}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {renderMatter(book.backMatter)}

            {/* Reviews */}
            {book.reviews?.length > 0 && (
              <div>
                <h3 className="font-semibold text-lg mb-3">Reviews</h3>
                <div className="space-y-3">
                  {book.reviews.map((r: any) => (
                    <div key={r.id} className="bg-slate-800/50 border border-slate-700 rounded-xl p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <div className="flex text-yellow-400">
                          {[...Array(r.rating)].map((_, i) => <Star key={i} size={12} fill="currentColor" />)}
                        </div>
                        <span className="text-slate-400 text-sm">{r.reviewer?.name}</span>
                      </div>
                      {r.comment && <p className="text-slate-300 text-sm">{r.comment}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right: Purchase Card */}
          <div className="space-y-4">
            <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 sticky top-24">
              <p className="text-4xl font-bold text-white mb-1">{price === 0 ? 'Free' : `$${price.toFixed(2)}`}</p>
              <p className="text-slate-400 text-sm mb-5">{book.book?.chapters?.length} chapters</p>

              {alreadyOwned ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-emerald-400 bg-emerald-900/20 border border-emerald-700 rounded-xl p-3">
                    <CheckCircle size={18} />
                    <span className="font-semibold">You own this book</span>
                  </div>
                  <Link
                    href="/library"
                    className="block w-full text-center bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors"
                  >
                    Read in Library
                  </Link>
                </div>
              ) : !authChecked ? (
                <div className="w-full h-12 bg-slate-700 rounded-xl animate-pulse" />
              ) : !isLoggedIn ? (
                <Link
                  href={`/auth/login?next=${encodeURIComponent(`/books/${bookId}`)}`}
                  className="block w-full text-center bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors"
                >
                  {price === 0 ? 'Log in to read free' : 'Login to Purchase'}
                </Link>
              ) : price === 0 ? (
                <button
                  onClick={handleBuyWithCredits}
                  disabled={buying}
                  className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold py-3 rounded-xl transition-colors"
                >
                  {buying ? 'Adding...' : 'Get for free'}
                </button>
              ) : (
                <div className="space-y-3">
                  <button
                    onClick={handleBuyWithCard}
                    disabled={buying}
                    className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold py-3 rounded-xl transition-colors"
                  >
                    <CreditCard size={18} />
                    {buying ? 'Processing...' : `Pay $${price.toFixed(2)} with Card`}
                  </button>
                  <button
                    onClick={handleBuyWithCredits}
                    disabled={buying || !hasEnoughCredits}
                    className="w-full flex items-center justify-center gap-2 bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 text-white font-semibold py-3 rounded-xl transition-colors"
                  >
                    <Wallet size={18} />
                    {`Pay $${price.toFixed(2)} with Credits`}
                  </button>
                  {creditBalance !== null && (
                    <p className="text-xs text-center text-slate-500">
                      Balance: <span className={hasEnoughCredits ? 'text-emerald-400' : 'text-red-400'}>${creditBalance.toFixed(2)}</span>
                      {!hasEnoughCredits && (
                        <Link href="/account/topup" className="text-blue-400 hover:underline ml-1">Top up</Link>
                      )}
                    </p>
                  )}
                </div>
              )}

              <div className="border-t border-slate-700 my-5" />

              <button
                onClick={handleFollow}
                className="w-full flex items-center justify-center gap-2 border border-slate-600 hover:border-pink-500 text-slate-300 hover:text-pink-400 py-2.5 rounded-xl transition-colors text-sm"
              >
                <Heart size={16} className={following ? 'fill-pink-500 text-pink-500' : ''} />
                {following ? 'Following' : 'Follow'} ({followCount})
              </button>

              {/* Affiliate Share — free books have no sales to share */}
              <div className={price === 0 ? 'hidden' : 'mt-3'}>
                {!shareLink ? (
                  <button
                    onClick={handleGetShareLink}
                    disabled={generatingLink || !isLoggedIn}
                    className="w-full flex items-center justify-center gap-2 border border-slate-600 hover:border-blue-500 text-slate-300 hover:text-blue-400 py-2.5 rounded-xl transition-colors text-sm disabled:opacity-50"
                  >
                    <Share2 size={16} />
                    {generatingLink ? 'Generating...' : isLoggedIn ? 'Share & Earn 10%' : 'Login to Share & Earn'}
                  </button>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-400 text-center">Your affiliate link — earn 10% on sales!</p>
                    <div className="flex gap-2">
                      <input readOnly value={shareLink}
                        className="flex-1 bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-xs text-slate-300 truncate" />
                      <button
                        onClick={() => { navigator.clipboard.writeText(shareLink); setShareCopied(true); setTimeout(() => setShareCopied(false), 2000); }}
                        className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-lg text-xs whitespace-nowrap"
                      >
                        {shareCopied ? '✓ Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Author */}
              <div className="mt-5 pt-4 border-t border-slate-700">
                <p className="text-xs text-slate-500 mb-2">Written by</p>
                {source ? (
                  <span className="text-sm text-slate-300">{book.book?.user?.name}</span>
                ) : (
                  <Link href={`/writers/${book.book?.user?.id}`} className="flex items-center gap-2 hover:opacity-80">
                    <Avatar user={book.book?.user} className="w-8 h-8 text-sm shrink-0" />
                    <span className="text-sm text-slate-300">{book.book?.user?.name}</span>
                  </Link>
                )}
              </div>
            </div>

            {/* Leave Review */}
            {alreadyOwned && isLoggedIn && (
              <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5">
                <h3 className="font-semibold mb-3">Leave a Review</h3>
                {!reviewing ? (
                  <button onClick={() => setReviewing(true)}
                    className="w-full border border-slate-600 hover:border-yellow-500 text-slate-300 hover:text-yellow-400 py-2 rounded-xl text-sm transition-colors">
                    ⭐ Write a Review
                  </button>
                ) : (
                  <form onSubmit={handleReview} className="space-y-3">
                    <div className="flex gap-1">
                      {[1,2,3,4,5].map(n => (
                        <button key={n} type="button" onClick={() => setRating(n)}>
                          <Star size={20} className={n <= rating ? 'text-yellow-400 fill-yellow-400' : 'text-slate-600'} />
                        </button>
                      ))}
                    </div>
                    <textarea value={comment} onChange={e => setComment(e.target.value)}
                      placeholder="Share your thoughts..." rows={3}
                      className="w-full bg-slate-700 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white resize-none" />
                    <div className="flex gap-2">
                      <button type="submit" className="flex-1 bg-yellow-600 hover:bg-yellow-700 text-white py-2 rounded-lg text-sm">Submit</button>
                      <button type="button" onClick={() => setReviewing(false)} className="flex-1 border border-slate-600 text-slate-400 py-2 rounded-lg text-sm">Cancel</button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}