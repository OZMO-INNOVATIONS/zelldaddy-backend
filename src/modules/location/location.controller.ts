import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsNumber, Max, Min } from 'class-validator';
import { Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

class ReverseGeocodeDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}

@ApiTags('Location & Nearby')
@Controller()
export class LocationController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('locations/nearby')
  async nearby(
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('radiusKm') radiusKm = '20',
    @Query('limit') limit = '20',
  ) {
    const allowedRadii = [5, 10, 20, 50, 100];
    const parsedRadius = allowedRadii.includes(Number(radiusKm)) ? Number(radiusKm) : 20;
    const res = await this.db.query(
      `SELECT l.id, l.title, l.price_paise, l.condition, l.area, l.city, l.is_featured, l.created_at,
              round((extensions.st_distance(l.location, extensions.st_setsrid(extensions.st_makepoint($2,$1),4326)::extensions.geography)/1000.0)::numeric, 1) AS distance_km,
              (SELECT li.public_url FROM public.listing_images li WHERE li.listing_id = l.id ORDER BY li.is_cover DESC, li.sort_order ASC LIMIT 1) AS cover_image_url
       FROM public.listings l
       WHERE l.status = 'active'
         AND extensions.st_dwithin(l.location, extensions.st_setsrid(extensions.st_makepoint($2,$1),4326)::extensions.geography, $3)
       ORDER BY distance_km ASC, l.created_at DESC
       LIMIT $4`,
      [Number(lat), Number(lng), parsedRadius * 1000, Math.min(Number(limit) || 20, 50)],
    );
    return { radiusKm: parsedRadius, items: res.rows };
  }

  @Public()
  @Post('location/reverse-geocode')
  async reverseGeocode(@Body() dto: ReverseGeocodeDto) {
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('lat', dto.lat.toString());
    url.searchParams.set('lon', dto.lng.toString());
    url.searchParams.set('addressdetails', '1');

    const response = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'ZellDaddyBackend/1.0 (+https://zelldaddy.com)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      throw new BadRequestException('Unable to resolve address for the provided coordinates');
    }

    const payload = (await response.json()) as {
      display_name?: string;
      address?: Record<string, string>;
    };
    const addr = payload.address ?? {};

    return {
      lat: dto.lat,
      lng: dto.lng,
      area: addr.suburb || addr.neighbourhood || addr.quarter || addr.village || addr.town || '',
      city: addr.city || addr.town || addr.village || addr.municipality || addr.county || '',
      district: addr.state_district || addr.county || '',
      state: addr.state || '',
      country: addr.country || 'India',
      postalCode: addr.postcode || '',
      displayName: payload.display_name || '',
      source: 'gps',
      updatedAt: new Date().toISOString(),
    };
  }
}
