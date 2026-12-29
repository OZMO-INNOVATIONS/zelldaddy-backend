import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';

@ApiTags('Categories')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get()
  async list() {
    const cats = await this.db.query(
      `SELECT id, name, slug, icon_key, description, spec_schema, is_popular, sort_order
       FROM public.categories WHERE is_active = true ORDER BY sort_order ASC`,
    );
    const subs = await this.db.query(
      `SELECT id, category_id, name, slug, spec_schema, sort_order
       FROM public.subcategories WHERE is_active = true ORDER BY sort_order ASC`,
    );
    const subMap = new Map<string, any[]>();
    for (const s of subs.rows) {
      const list = subMap.get(s.category_id) ?? [];
      list.push(s);
      subMap.set(s.category_id, list);
    }
    return cats.rows.map((c) => ({ ...c, subcategories: subMap.get(c.id) ?? [] }));
  }

  @Public()
  @Get(':id')
  async getOne(@Param('id') id: string) {
    const cat = await this.db.query(
      'SELECT id, name, slug, icon_key, description, spec_schema, is_popular, sort_order FROM public.categories WHERE id = $1 AND is_active = true',
      [id],
    );
    if (!cat.rows[0]) throw new NotFoundException('Category not found');
    const subs = await this.db.query(
      'SELECT id, name, slug, spec_schema, sort_order FROM public.subcategories WHERE category_id = $1 AND is_active = true ORDER BY sort_order ASC',
      [id],
    );
    return { ...cat.rows[0], subcategories: subs.rows };
  }
}
