export const normalizeArabicText = (s: string): string => {
    return (s || '')
        .trim()
        .toLowerCase()
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/[\u064B-\u065F]/g, '');
};

export const isMenaAhmed = (nameOrUser?: string | null): boolean => {
    if (!nameOrUser || typeof nameOrUser !== 'string') return false;
    const clean = nameOrUser.trim().toLowerCase();
    const norm = normalizeArabicText(clean);

    if (clean === 'mena ahmed' || clean === 'mena' || clean === 'mena_ahmed' || clean === 'mena.ahmed') return true;
    if (clean.includes('mena') && (clean.includes('ahmed') || clean.includes('ahmad'))) return true;
    if (clean.startsWith('mena')) return true;

    if (norm.includes('مينا') || norm.includes('مينة')) return true;
    if ((norm.includes('منه') || norm.includes('منة')) && norm.includes('احمد')) return true;
    if (norm === 'منه' || norm === 'منة') return true;

    return false;
};
