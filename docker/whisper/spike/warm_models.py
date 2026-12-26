"""Download every RapidOCR 3.x model the spike benchmark uses, at image build time."""
from rapidocr import LangDet, LangRec, ModelType, OCRVersion, RapidOCR

CONFIGS = [
    (OCRVersion.PPOCRV5, ModelType.MOBILE, LangDet.CH, LangRec.CH),
    (OCRVersion.PPOCRV5, ModelType.SERVER, LangDet.CH, LangRec.CH),
    (OCRVersion.PPOCRV5, ModelType.MOBILE, LangDet.CH, LangRec.EN),
    (OCRVersion.PPOCRV6, ModelType.TINY, LangDet.MULTI, LangRec.CH),
    (OCRVersion.PPOCRV6, ModelType.SMALL, LangDet.MULTI, LangRec.CH),
    (OCRVersion.PPOCRV6, ModelType.MEDIUM, LangDet.MULTI, LangRec.CH),
]

for version, model_type, det_lang, rec_lang in CONFIGS:
    RapidOCR(params={
        "Global.log_level": "warning",
        "Det.ocr_version": version,
        "Det.model_type": model_type,
        "Det.lang_type": det_lang,
        "Rec.ocr_version": version,
        "Rec.model_type": model_type,
        "Rec.lang_type": rec_lang,
    })
    print("ready:", version.value, model_type.value, rec_lang.value, flush=True)
