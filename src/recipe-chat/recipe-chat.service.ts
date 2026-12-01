import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecommendRecipeDto } from './dto/recommend-recipe.dto';
import { ScanIngredientsDto } from './dto/scan-ingredients.dto';

@Injectable()
export class RecipeChatService {
  private readonly logger = new Logger(RecipeChatService.name);
  private readonly MODEL = 'gemini-3.6-flash';
  private readonly API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${this.MODEL}:generateContent`;

  constructor(private configService: ConfigService) { }

  private async sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async recommendRecipe(dto: RecommendRecipeDto) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new HttpException('GEMINI_API_KEY가 설정되지 않았습니다.', HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const lang = dto.lang === 'japanese' ? '일본어' : '한국어';

    const requestBody = {
      contents: [
        {
          parts: [
            {
              text: `당신은 AI 요리 도우미입니다. 식재료와 요청을 바탕으로 레시피 1~2개를 추천하세요.
응답 언어: ${lang}
식재료: ${dto.ingredients.join(', ')}
요청: ${dto.message}

다음 JSON 스키마를 반드시 따르세요:
{
  "replyText": "string",
  "recipes": [
    {
      "title": "string",
      "time": "string",
      "difficulty": "초급 또는 중급 또는 상급",
      "matchRate": "string (예: 95%)",
      "ingredients": ["string"],
      "instructions": ["string"]
    }
  ]
}`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.7,
      },
    };

    const MAX_RETRIES = 3;
    const RETRY_DELAY_MS = 3000;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        this.logger.log(`Gemini API 호출 시도 ${attempt}/${MAX_RETRIES} | key: ${apiKey.substring(0, 10)}...${apiKey.slice(-4)} | url: ${this.API_URL}`);

        const res = await fetch(`${this.API_URL}?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });

        // 503은 일시적 과부하 → 재시도
        if (res.status === 503 && attempt < MAX_RETRIES) {
          this.logger.warn(`503 과부하. ${RETRY_DELAY_MS / 1000}초 후 재시도... (${attempt}/${MAX_RETRIES})`);
          await this.sleep(RETRY_DELAY_MS);
          continue;
        }

        if (!res.ok) {
          const errBody = await res.text();
          this.logger.error(`Gemini API HTTP ${res.status}: ${errBody}`);
          throw new Error(`Gemini 응답 오류 (${res.status}): ${errBody}`);
        }

        const data: any = await res.json();
        const responseText: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

        const cleanJson = responseText
          .replace(/^```json\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        return JSON.parse(cleanJson);
      } catch (error: any) {
        if (attempt === MAX_RETRIES) {
          this.logger.error('Gemini API 최종 실패', error?.message);
          throw new HttpException(
            `AI 레시피 추천 실패: ${error.message}`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
        this.logger.warn(`오류 발생, 재시도 중... (${attempt}/${MAX_RETRIES}): ${error?.message}`);
        await this.sleep(RETRY_DELAY_MS);
      }
    }
  }

  async scanIngredients(dto: ScanIngredientsDto) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new HttpException('GEMINI_API_KEY가 설정되지 않았습니다.', HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const lang = dto.lang === 'japanese' ? '일본어' : '한국어';

    let mimeType = 'image/jpeg';
    let base64Data = dto.image;

    const match = dto.image.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
    if (match) {
      mimeType = match[1];
      base64Data = match[2];
    }

    const requestBody = {
      contents: [
        {
          parts: [
            {
              text: `당신은 사진 속 식재료를 정확하게 식별하는 AI 도우미입니다.
제공된 사진(냉장고, 식탁, 선반, 보관 용기 등)을 분석하여 요리에 사용할 수 있는 모든 식재료(채소, 과일, 육류, 해산물, 유제품, 조미료, 가공식품 등)를 추출하세요.
단어는 간결하고 명확한 기본 식재료 명칭으로 작성하세요 (예: "양파", "토마토", "삼겹살", "계란").
응답 언어: ${lang}

반드시 다음 JSON 스키마를 엄격히 준수하여 응답하세요:
{
  "ingredients": ["식재료1", "식재료2", ...]
}
사진에서 식재료를 전혀 찾을 수 없는 경우 빈 배열로 반환하세요:
{
  "ingredients": []
}`,
            },
            {
              inlineData: {
                mimeType,
                data: base64Data,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
      },
    };

    const MAX_RETRIES = 3;
    const RETRY_DELAY_MS = 2500;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        this.logger.log(`Gemini Vision 식재료 스캔 시도 ${attempt}/${MAX_RETRIES}`);

        const res = await fetch(`${this.API_URL}?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });

        if (res.status === 503 && attempt < MAX_RETRIES) {
          this.logger.warn(`503 과부하. ${RETRY_DELAY_MS / 1000}초 후 재시도... (${attempt}/${MAX_RETRIES})`);
          await this.sleep(RETRY_DELAY_MS);
          continue;
        }

        if (!res.ok) {
          const errBody = await res.text();
          this.logger.error(`Gemini Vision API HTTP ${res.status}: ${errBody}`);
          throw new Error(`Gemini 응답 오류 (${res.status}): ${errBody}`);
        }

        const data: any = await res.json();
        const responseText: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

        const cleanJson = responseText
          .replace(/^```json\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        const parsed = JSON.parse(cleanJson);
        return {
          ingredients: Array.isArray(parsed.ingredients) ? parsed.ingredients : [],
        };
      } catch (error: any) {
        if (attempt === MAX_RETRIES) {
          this.logger.error('Gemini Vision 식재료 스캔 최종 실패', error?.message);
          throw new HttpException(
            `식재료 스캔 실패: ${error.message}`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
        this.logger.warn(`오류 발생, 재시도 중... (${attempt}/${MAX_RETRIES}): ${error?.message}`);
        await this.sleep(RETRY_DELAY_MS);
      }
    }
  }
}
