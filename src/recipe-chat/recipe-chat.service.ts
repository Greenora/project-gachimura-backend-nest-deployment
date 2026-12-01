import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecommendRecipeDto } from './dto/recommend-recipe.dto';
import { ScanIngredientsDto } from './dto/scan-ingredients.dto';

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return '알 수 없는 오류';
}

@Injectable()
export class RecipeChatService {
  private readonly logger = new Logger(RecipeChatService.name);
  private readonly MODEL = 'gemini-3.6-flash';
  private readonly API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${this.MODEL}:generateContent`;

  constructor(private configService: ConfigService) {}

  private async sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Data URL 프리픽스를 분리하고 공백/개행/URL-safe 문자를 정제한 뒤,
   * 손상되거나 중간에 잘린 Base64인지 Buffer 왕복 검증으로 사전 확인한다.
   */
  private parseAndValidateBase64Image(rawImage: string): {
    mimeType: string;
    base64Data: string;
  } {
    const trimmed = rawImage.trim();
    let mimeType = 'image/jpeg';
    let payload = trimmed;

    const dataUrlMatch = trimmed.match(
      /^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,([\s\S]+)$/i,
    );
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1];
      payload = dataUrlMatch[2];
    }

    // 공백 및 개행 제거 + URL-safe Base64(-, _) 표준 치환
    let cleanBase64 = payload
      .replace(/\s+/g, '')
      .replace(/-/g, '+')
      .replace(/_/g, '/');

    // 패딩('=') 누락 시 길이를 4의 배수로 보정 (나머지 1은 구조적으로 불가능)
    const remainder = cleanBase64.length % 4;
    if (remainder === 2) {
      cleanBase64 += '==';
    } else if (remainder === 3) {
      cleanBase64 += '=';
    }

    this.logger.debug(
      `Base64 검증 | mimeType: ${mimeType}, length: ${cleanBase64.length}, end: ${cleanBase64.slice(-20)}`,
    );

    const isStrictBase64 =
      cleanBase64.length > 0 &&
      cleanBase64.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64);

    const decodedBuffer = isStrictBase64
      ? Buffer.from(cleanBase64, 'base64')
      : Buffer.alloc(0);

    if (
      !isStrictBase64 ||
      decodedBuffer.length === 0 ||
      decodedBuffer.toString('base64') !== cleanBase64
    ) {
      this.logger.error(
        `손상되거나 잘린 Base64 이미지 수신 | length: ${cleanBase64.length}, end: ${cleanBase64.slice(-20)}`,
      );
      throw new HttpException(
        '유효하지 않거나 손상된 Base64 이미지 데이터입니다. 전체 이미지 Base64 문자열이 올바르게 전달되었는지 확인해 주세요.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return { mimeType, base64Data: cleanBase64 };
  }

  /**
   * Gemini API를 호출하고 JSON 응답을 파싱한다.
   * 429 및 5xx 일시적 오류만 재시도하며, 4xx(400 등) 클라이언트 오류는 재시도 없이 즉시 반환한다.
   */
  private async callGeminiJson<T>(
    requestBody: Record<string, unknown>,
    contextLabel: string,
    maxRetries: number,
    retryDelayMs: number,
  ): Promise<T> {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    if (!apiKey) {
      throw new HttpException(
        'GEMINI_API_KEY가 설정되지 않았습니다.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        this.logger.log(
          `Gemini ${contextLabel} 호출 시도 ${attempt}/${maxRetries} | key: ${apiKey.substring(0, 10)}...${apiKey.slice(-4)} | url: ${this.API_URL}`,
        );

        const res = await fetch(`${this.API_URL}?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });

        const isRetryableStatus = res.status === 429 || res.status >= 500;

        if (!res.ok) {
          const errBody = await res.text();
          this.logger.error(`Gemini API HTTP ${res.status}: ${errBody}`);

          if (isRetryableStatus && attempt < maxRetries) {
            this.logger.warn(
              `${res.status} 일시적 오류. ${retryDelayMs / 1000}초 후 재시도... (${attempt}/${maxRetries})`,
            );
            await this.sleep(retryDelayMs);
            continue;
          }

          // 400 등 비재시도 4xx 에러는 상태 코드를 보존해 즉시 반환
          if (!isRetryableStatus) {
            throw new HttpException(
              `${contextLabel} 실패: Gemini 응답 오류 (${res.status}): ${errBody}`,
              res.status,
            );
          }

          throw new Error(`Gemini 응답 오류 (${res.status}): ${errBody}`);
        }

        const data = (await res.json()) as GeminiApiResponse;
        const responseText: string =
          data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

        const cleanJson = responseText
          .replace(/^```json\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        return JSON.parse(cleanJson) as T;
      } catch (error: unknown) {
        if (error instanceof HttpException) {
          throw error;
        }
        const message = getErrorMessage(error);
        if (attempt === maxRetries) {
          this.logger.error(`Gemini ${contextLabel} 최종 실패`, message);
          throw new HttpException(
            `${contextLabel} 실패: ${message}`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
        this.logger.warn(
          `오류 발생, 재시도 중... (${attempt}/${maxRetries}): ${message}`,
        );
        await this.sleep(retryDelayMs);
      }
    }

    throw new HttpException(
      `${contextLabel} 실패`,
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  async recommendRecipe(dto: RecommendRecipeDto) {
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

    return this.callGeminiJson(requestBody, 'AI 레시피 추천', 3, 3000);
  }

  async scanIngredients(dto: ScanIngredientsDto) {
    const lang = dto.lang === 'japanese' ? '일본어' : '한국어';
    const { mimeType, base64Data } = this.parseAndValidateBase64Image(
      dto.image,
    );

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

    const parsed = await this.callGeminiJson<{ ingredients?: unknown }>(
      requestBody,
      '식재료 스캔',
      3,
      2500,
    );

    return {
      ingredients: Array.isArray(parsed.ingredients) ? parsed.ingredients : [],
    };
  }
}
